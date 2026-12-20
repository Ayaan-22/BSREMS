// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPropertyRegistry} from "./interfaces/IPropertyRegistry.sol";

/// @title RentalAgreement
/// @notice On-chain rental agreement and rent payment tracker for listed properties.
contract RentalAgreement is AccessControl, Pausable, ReentrancyGuard {
    bytes32 public constant ARBITER_ROLE = keccak256("ARBITER_ROLE");

    enum RentalStatus {
        Active,
        Completed,
        Terminated,
        Disputed
    }

    struct Rental {
        uint256 propertyId;
        address tenant;
        address landlord;
        uint256 monthlyRent;
        uint256 deposit;
        uint256 startDate;
        uint256 endDate;
        RentalStatus status;
    }

    struct Payment {
        uint256 amount;
        uint256 paidAt;
        address payer;
    }

    struct Offer {
        address landlord;
        address tenant;
        uint256 monthlyRent;
        uint256 deposit;
        uint256 startDate;
        uint256 endDate;
    }

    uint256 public constant RENT_PERIOD = 30 days;
    uint256 public constant DISPUTE_GRACE = 30 days;
    mapping(uint256 => Offer) public offers;
    mapping(uint256 => uint256) public activeRental;
    mapping(uint256 => uint256) public disputeStartedAt;
    mapping(uint256 => bool) public tenantTerminatedEarly;
    mapping(address => uint256) public withdrawable;
    mapping(address => uint256[]) private walletRentals;

    IPropertyRegistry public registry;
    uint256 public rentalCount;
    mapping(uint256 => Rental) public rentals;
    mapping(uint256 => Payment[]) private rentPayments;

    event RentalOffered(uint256 indexed propertyId, address indexed tenant);
    event RentalOfferCancelled(uint256 indexed propertyId);
    event Withdrawal(address indexed account, address indexed recipient, uint256 amount);
    event RentalCreated(uint256 indexed rentalId, uint256 indexed propertyId, address indexed tenant);
    event RentPaid(uint256 indexed rentalId, address indexed tenant, uint256 amount);
    event RentalTerminated(uint256 indexed rentalId);
    event DepositReleased(uint256 indexed rentalId, uint256 amount);
    event RentalDisputeResolved(uint256 indexed rentalId, bool terminated);
    event RentalDisputed(uint256 indexed rentalId, address indexed raisedBy);

    error InvalidRental();
    error InvalidAmount();
    error InvalidStatus();
    error NotParticipant();

    /// @notice Deploys rental agreement manager.
    /// @param admin Admin and arbiter wallet.
    /// @param registryAddress Property registry address.
    constructor(address admin, address registryAddress) {
        require(admin != address(0), "admin required");
        require(registryAddress != address(0), "registry required");
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ARBITER_ROLE, admin);
        registry = IPropertyRegistry(registryAddress);
    }

    function offerRental(uint256 propertyId, address tenant, uint256 monthlyRent, uint256 deposit,
        uint256 startDate, uint256 endDate) external whenNotPaused
    {
        if (registry.ownerOfProperty(propertyId) != msg.sender || tenant == msg.sender || tenant == address(0)) revert NotParticipant();
        if (activeRental[propertyId] != 0 || registry.statusOf(propertyId) != IPropertyRegistry.PropertyStatus.Active) revert InvalidStatus();
        if (monthlyRent == 0 || deposit == 0 || startDate < block.timestamp || endDate <= startDate ||
            endDate - startDate > 5 * 365 days) revert InvalidAmount();
        offers[propertyId] = Offer(msg.sender, tenant, monthlyRent, deposit, startDate, endDate);
        emit RentalOffered(propertyId, tenant);
    }

    function cancelOffer(uint256 propertyId) external {
        if (offers[propertyId].landlord != msg.sender) revert NotParticipant();
        delete offers[propertyId];
        emit RentalOfferCancelled(propertyId);
    }

    /// @notice Creates a rental agreement and deposits the security deposit.
    /// @param propertyId Property id.
    /// @param monthlyRent Monthly rent in wei.
    /// @param startDate Rental start date.
    /// @param endDate Rental end date.
    /// @return rentalId Newly created rental id.
    function createRental(uint256 propertyId, uint256 monthlyRent, uint256 startDate, uint256 endDate)
        external
        payable
        whenNotPaused
        nonReentrant
        returns (uint256 rentalId)
    {
        address landlord = registry.ownerOfProperty(propertyId);
        Offer memory offer = offers[propertyId];
        if (offer.landlord != landlord || offer.tenant != msg.sender) revert NotParticipant();
        if (activeRental[propertyId] != 0 || startDate <= block.timestamp) revert InvalidStatus();
        if (monthlyRent != offer.monthlyRent || msg.value != offer.deposit ||
            startDate != offer.startDate || endDate != offer.endDate) revert InvalidAmount();
        registry.rentalLock(propertyId);
        delete offers[propertyId];
        rentalId = ++rentalCount;
        activeRental[propertyId] = rentalId;
        walletRentals[msg.sender].push(rentalId);
        walletRentals[landlord].push(rentalId);
        rentals[rentalId] = Rental({
            propertyId: propertyId,
            tenant: msg.sender,
            landlord: landlord,
            monthlyRent: monthlyRent,
            deposit: msg.value,
            startDate: startDate,
            endDate: endDate,
            status: RentalStatus.Active
        });
        emit RentalCreated(rentalId, propertyId, msg.sender);
    }

    /// @notice Pays rent to the landlord and records payment history.
    /// @param rentalId Rental id.
    function payRent(uint256 rentalId) external payable whenNotPaused nonReentrant {
        Rental storage rental = _rental(rentalId);
        if (rental.status != RentalStatus.Active) revert InvalidStatus();
        if (msg.sender != rental.tenant) revert NotParticipant();
        if (block.timestamp < rental.startDate || block.timestamp >= rental.endDate ||
            rentPayments[rentalId].length > (block.timestamp - rental.startDate) / RENT_PERIOD) revert InvalidStatus();
        if (msg.value != rental.monthlyRent) revert InvalidAmount();
        rentPayments[rentalId].push(Payment({amount: msg.value, paidAt: block.timestamp, payer: msg.sender}));
        withdrawable[rental.landlord] += msg.value;
        emit RentPaid(rentalId, msg.sender, msg.value);
    }

    /// @notice Terminates a rental. Early termination keeps 25% deposit as penalty.
    /// @param rentalId Rental id.
    function terminateRental(uint256 rentalId) external nonReentrant {
        Rental storage rental = _rental(rentalId);
        if (msg.sender != rental.tenant && msg.sender != rental.landlord) revert NotParticipant();
        bool expiredDispute = rental.status == RentalStatus.Disputed &&
            block.timestamp >= disputeStartedAt[rentalId] + DISPUTE_GRACE;
        if (rental.status != RentalStatus.Active && !expiredDispute) revert InvalidStatus();
        bool early = block.timestamp < rental.endDate;
        tenantTerminatedEarly[rentalId] = early && !expiredDispute && msg.sender == rental.tenant;
        _close(rental, early ? RentalStatus.Terminated : RentalStatus.Completed);
        emit RentalTerminated(rentalId);
    }

    /// @notice Releases deposit after completion or termination.
    /// @param rentalId Rental id.
    function releaseDeposit(uint256 rentalId) external nonReentrant {
        Rental storage rental = _rental(rentalId);
        if (msg.sender != rental.landlord && msg.sender != rental.tenant && !hasRole(ARBITER_ROLE, msg.sender)) revert NotParticipant();
        if (rental.status == RentalStatus.Active || rental.status == RentalStatus.Disputed) revert InvalidStatus();
        uint256 amount = rental.deposit;
        if (amount == 0) revert InvalidAmount();
        rental.deposit = 0;
        uint256 penalty = tenantTerminatedEarly[rentalId] ? amount / 4 : 0;
        uint256 tenantAmount = amount - penalty;
        withdrawable[rental.landlord] += penalty;
        withdrawable[rental.tenant] += tenantAmount;
        emit DepositReleased(rentalId, tenantAmount);
    }

    /// @notice Raises a rental dispute.
    /// @param rentalId Rental id.
    function raiseDispute(uint256 rentalId) external whenNotPaused {
        Rental storage rental = _rental(rentalId);
        if (msg.sender != rental.tenant && msg.sender != rental.landlord) revert NotParticipant();
        if (rental.status != RentalStatus.Active) revert InvalidStatus();
        rental.status = RentalStatus.Disputed;
        disputeStartedAt[rentalId] = block.timestamp;
        emit RentalDisputed(rentalId, msg.sender);
    }

    /// @notice Resolves a dispute by restoring or terminating the agreement.
    function resolveDispute(uint256 rentalId, bool terminate) external onlyRole(ARBITER_ROLE) whenNotPaused {
        Rental storage rental = _rental(rentalId);
        if (rental.status != RentalStatus.Disputed) revert InvalidStatus();
        if (block.timestamp >= disputeStartedAt[rentalId] + DISPUTE_GRACE) revert InvalidStatus();
        if (terminate || block.timestamp >= rental.endDate) {
            _close(rental, block.timestamp >= rental.endDate ? RentalStatus.Completed : RentalStatus.Terminated);
        } else {
            rental.status = RentalStatus.Active;
        }
        emit RentalDisputeResolved(rentalId, terminate);
    }

    function withdrawTo(address payable recipient) external nonReentrant {
        uint256 amount = withdrawable[msg.sender];
        if (amount == 0 || recipient == address(0)) revert InvalidAmount();
        withdrawable[msg.sender] = 0;
        (bool ok,) = recipient.call{value: amount}("");
        require(ok, "withdrawal failed");
        emit Withdrawal(msg.sender, recipient, amount);
    }

    function _close(Rental storage rental, RentalStatus status) private {
        rental.status = status;
        activeRental[rental.propertyId] = 0;
        registry.rentalUnlock(rental.propertyId);
    }

    /// @notice Returns rent payment history.
    /// @param rentalId Rental id.
    /// @return payments Payment records.
    function getRentPaymentHistory(uint256 rentalId) external view returns (Payment[] memory payments) {
        if (rentalId == 0 || rentalId > rentalCount) revert InvalidRental();
        return rentPayments[rentalId];
    }

    /// @notice Pauses rental operations.
    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }

    /// @notice Unpauses rental operations.
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    function recentRentals(address wallet) external view returns (uint256[] memory ids) {
        uint256[] storage records = walletRentals[wallet];
        uint256 size = records.length > 20 ? 20 : records.length;
        ids = new uint256[](size);
        for (uint256 i; i < size; i++) ids[i] = records[records.length - 1 - i];
    }

    function _rental(uint256 rentalId) internal view returns (Rental storage rental) {
        if (rentalId == 0 || rentalId > rentalCount) revert InvalidRental();
        rental = rentals[rentalId];
    }
}
