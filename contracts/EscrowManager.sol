// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {AccessControlUpgradeable} from "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import {PausableUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {IPropertyRegistry} from "./interfaces/IPropertyRegistry.sol";
import {PropertyToken} from "./PropertyToken.sol";
import {UpgradeableReentrancyGuard} from "./UpgradeableReentrancyGuard.sol";

/// @title EscrowManager
/// @notice Holds buyer funds until real-estate sale conditions are approved or disputed.
contract EscrowManager is Initializable, AccessControlUpgradeable, OwnableUpgradeable, PausableUpgradeable, UpgradeableReentrancyGuard, UUPSUpgradeable {
    bytes32 public constant ARBITER_ROLE = keccak256("ARBITER_ROLE");
    uint256 public constant FEE_DENOMINATOR = 10_000;

    enum EscrowStatus {
        Pending,
        Active,
        Completed,
        Disputed,
        Refunded,
        Cancelled
    }

    struct Escrow {
        uint256 propertyId;
        address buyer;
        address seller;
        uint256 amount;
        EscrowStatus status;
        uint256 depositedAt;
        uint256 deadline;
        bool buyerApproved;
        bool sellerApproved;
    }

    mapping(uint256 => Escrow) public escrows;
    mapping(uint256 => uint256) public propertyEscrow;
    uint256 public escrowCount;
    uint256 public platformFeePercent;
    uint256 public accruedFees;
    address public feeCollector;
    IPropertyRegistry public registry;
    PropertyToken public propertyToken;

    // Keep new storage after the original proxy fields.
    mapping(address => uint256) public withdrawable;
    mapping(uint256 => uint256) public quotedPrice;
    mapping(uint256 => uint256) public agreedFeeBps;
    mapping(address => uint256[]) private walletEscrows;
    uint256 public constant DISPUTE_GRACE = 30 days;

    event Withdrawal(address indexed account, address indexed recipient, uint256 amount);
    event EscrowCreated(uint256 indexed escrowId, uint256 indexed propertyId, address buyer);
    event FundsDeposited(uint256 indexed escrowId, uint256 amount);
    event EscrowCompleted(uint256 indexed escrowId);
    event EscrowDisputed(uint256 indexed escrowId, address raisedBy);
    event EscrowRefunded(uint256 indexed escrowId);
    event EscrowCancelled(uint256 indexed escrowId);
    event DisputeResolved(uint256 indexed escrowId, bool releaseToSeller);
    event FeeCollectorUpdated(address indexed feeCollector);
    event PlatformFeeUpdated(uint256 feeBps);

    error InvalidEscrow();
    error InvalidProperty();
    error InvalidAmount();
    error InvalidStatus();
    error NotParticipant();
    error DeadlineActive();
    error DeadlineExpired();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Initializes escrow manager.
    /// @param admin Admin and arbiter wallet.
    /// @param registryAddress Property registry address.
    /// @param tokenAddress Property token address.
    /// @param collector Platform fee collector.
    function initialize(address admin, address registryAddress, address tokenAddress, address collector) public initializer {
        require(admin != address(0), "admin required");
        require(registryAddress != address(0), "registry required");
        require(tokenAddress != address(0), "token required");
        require(collector != address(0), "collector required");
        __AccessControl_init();
        __Ownable_init(admin);
        __Pausable_init();
        __UpgradeableReentrancyGuard_init();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ARBITER_ROLE, admin);
        registry = IPropertyRegistry(registryAddress);
        propertyToken = PropertyToken(tokenAddress);
        feeCollector = collector;
        platformFeePercent = 200;
    }

    /// @notice Creates escrow and optionally deposits funds in the same transaction.
    /// @param propertyId Property id.
    /// @param seller Seller wallet.
    /// @param deadline Unix timestamp after which buyer can refund active escrow.
    /// @return escrowId Newly created escrow id.
    function createEscrow(uint256 propertyId, address seller, uint256 deadline)
        external
        payable
        whenNotPaused
        nonReentrant
        returns (uint256 escrowId)
    {
        if (propertyId == 0) revert InvalidProperty();
        if (deadline != 0 && (deadline <= block.timestamp || deadline > block.timestamp + 30 days)) revert DeadlineExpired();
        if (seller == address(0) || seller != registry.ownerOfProperty(propertyId)) revert InvalidProperty();
        if (msg.sender == seller) revert NotParticipant();
        if (propertyEscrow[propertyId] != 0 || registry.statusOf(propertyId) != IPropertyRegistry.PropertyStatus.Active) revert InvalidStatus();
        uint256 price = registry.priceOf(propertyId);
        if (price == 0) revert InvalidAmount();

        escrowId = ++escrowCount;
        escrows[escrowId] = Escrow({
            propertyId: propertyId,
            buyer: msg.sender,
            seller: seller,
            amount: 0,
            status: EscrowStatus.Pending,
            depositedAt: 0,
            deadline: deadline == 0 ? block.timestamp + 30 days : deadline,
            buyerApproved: false,
            sellerApproved: false
        });
        walletEscrows[msg.sender].push(escrowId);
        quotedPrice[escrowId] = price;
        agreedFeeBps[escrowId] = platformFeePercent;
        emit EscrowCreated(escrowId, propertyId, msg.sender);
        if (msg.value > 0) _deposit(escrowId, msg.value);
    }

    /// @notice Deposits buyer funds into escrow.
    /// @param escrowId Escrow id.
    function depositFunds(uint256 escrowId) external payable whenNotPaused nonReentrant {
        _deposit(escrowId, msg.value);
    }

    /// @notice Approves the deal as buyer or seller. Releases funds when both approve.
    /// @param escrowId Escrow id.
    function approveDeal(uint256 escrowId) external whenNotPaused nonReentrant {
        Escrow storage escrow = _escrow(escrowId);
        if (escrow.status != EscrowStatus.Active) revert InvalidStatus();
        if (block.timestamp >= escrow.deadline) revert DeadlineExpired();
        if (msg.sender == escrow.buyer) escrow.buyerApproved = true;
        else if (msg.sender == escrow.seller) escrow.sellerApproved = true;
        else revert NotParticipant();
        if (escrow.buyerApproved && escrow.sellerApproved) _releaseFunds(escrowId);
    }

    /// @notice Releases funds when both parties have approved.
    /// @param escrowId Escrow id.
    function releaseFunds(uint256 escrowId) external whenNotPaused nonReentrant {
        Escrow storage escrow = _escrow(escrowId);
        if (!escrow.buyerApproved || !escrow.sellerApproved) revert InvalidStatus();
        _releaseFunds(escrowId);
    }

    /// @notice Raises a dispute by buyer or seller.
    /// @param escrowId Escrow id.
    function raiseDispute(uint256 escrowId) external whenNotPaused {
        Escrow storage escrow = _escrow(escrowId);
        if (escrow.status != EscrowStatus.Active) revert InvalidStatus();
        if (block.timestamp >= escrow.deadline) revert DeadlineExpired();
        if (msg.sender != escrow.buyer && msg.sender != escrow.seller) revert NotParticipant();
        escrow.status = EscrowStatus.Disputed;
        emit EscrowDisputed(escrowId, msg.sender);
    }

    /// @notice Resolves a dispute by either releasing to seller or refunding buyer.
    /// @param escrowId Escrow id.
    /// @param releaseToSeller True to complete sale, false to refund.
    function resolveDispute(uint256 escrowId, bool releaseToSeller) external onlyRole(ARBITER_ROLE) whenNotPaused nonReentrant {
        Escrow storage escrow = _escrow(escrowId);
        if (escrow.status != EscrowStatus.Disputed) revert InvalidStatus();
        if (block.timestamp >= escrow.deadline + DISPUTE_GRACE) revert DeadlineExpired();
        if (releaseToSeller) _releaseFunds(escrowId);
        else _refund(escrowId);
        emit DisputeResolved(escrowId, releaseToSeller);
    }

    /// @notice Cancels pending escrow or refunds an expired active escrow.
    /// @param escrowId Escrow id.
    function cancelEscrow(uint256 escrowId) external nonReentrant {
        Escrow storage escrow = _escrow(escrowId);
        if (msg.sender != escrow.buyer && msg.sender != escrow.seller) revert NotParticipant();
        if (escrow.status == EscrowStatus.Pending) {
            escrow.status = EscrowStatus.Cancelled;
            emit EscrowCancelled(escrowId);
            return;
        }
        if (escrow.status == EscrowStatus.Disputed) {
            if (block.timestamp < escrow.deadline + DISPUTE_GRACE) revert DeadlineActive();
        } else {
            if (escrow.status != EscrowStatus.Active) revert InvalidStatus();
            if (block.timestamp < escrow.deadline) revert DeadlineActive();
        }
        _refund(escrowId);
    }

    function withdrawTo(address payable recipient) external nonReentrant {
        uint256 amount = withdrawable[msg.sender];
        if (amount == 0 || recipient == address(0)) revert InvalidAmount();
        withdrawable[msg.sender] = 0;
        (bool ok,) = recipient.call{value: amount}("");
        require(ok, "withdrawal failed");
        emit Withdrawal(msg.sender, recipient, amount);
    }

    /// @notice Withdraws accrued platform fees.
    function withdrawFees() external onlyOwner nonReentrant {
        uint256 amount = accruedFees;
        accruedFees = 0;
        (bool ok,) = feeCollector.call{value: amount}("");
        require(ok, "fee transfer failed");
    }

    /// @notice Updates fee collector.
    /// @param collector New collector wallet.
    function setFeeCollector(address collector) external onlyOwner {
        require(collector != address(0), "collector required");
        feeCollector = collector;
        emit FeeCollectorUpdated(collector);
    }

    /// @notice Updates platform fee in basis points.
    /// @param feeBps Fee in basis points, capped at 10%.
    function setPlatformFeePercent(uint256 feeBps) external onlyOwner {
        require(feeBps <= 1000, "fee too high");
        platformFeePercent = feeBps;
        emit PlatformFeeUpdated(feeBps);
    }

    /// @notice Pauses escrow operations.
    function pause() external onlyOwner {
        _pause();
    }

    /// @notice Unpauses escrow operations.
    function unpause() external onlyOwner {
        _unpause();
    }

    function _deposit(uint256 escrowId, uint256 amount) internal {
        Escrow storage escrow = _escrow(escrowId);
        if (msg.sender != escrow.buyer) revert NotParticipant();
        if (escrow.status != EscrowStatus.Pending) revert InvalidStatus();
        if (block.timestamp >= escrow.deadline) revert DeadlineExpired();
        if (amount == 0 || amount != quotedPrice[escrowId] || amount != registry.priceOf(escrow.propertyId)) revert InvalidAmount();
        if (registry.ownerOfProperty(escrow.propertyId) != escrow.seller) revert InvalidProperty();
        if (propertyEscrow[escrow.propertyId] != 0) revert InvalidStatus();
        propertyEscrow[escrow.propertyId] = escrowId;
        registry.escrowLock(escrow.propertyId);
        walletEscrows[escrow.seller].push(escrowId);
        escrow.amount = amount;
        escrow.status = EscrowStatus.Active;
        escrow.depositedAt = block.timestamp;
        emit FundsDeposited(escrowId, amount);
    }

    function _releaseFunds(uint256 escrowId) internal {
        Escrow storage escrow = _escrow(escrowId);
        if (escrow.status != EscrowStatus.Active && escrow.status != EscrowStatus.Disputed) revert InvalidStatus();
        escrow.status = EscrowStatus.Completed;
        propertyEscrow[escrow.propertyId] = 0;
        uint256 fee = (escrow.amount * agreedFeeBps[escrowId]) / FEE_DENOMINATOR;
        uint256 sellerAmount = escrow.amount - fee;
        accruedFees += fee;
        registry.transferPropertyOwnership(escrow.propertyId, escrow.buyer);
        propertyToken.mintDeed(escrow.buyer, escrow.propertyId, registry.metadataOf(escrow.propertyId));
        withdrawable[escrow.seller] += sellerAmount;
        emit EscrowCompleted(escrowId);
    }

    function _refund(uint256 escrowId) internal {
        Escrow storage escrow = _escrow(escrowId);
        uint256 amount = escrow.amount;
        escrow.amount = 0;
        escrow.status = EscrowStatus.Refunded;
        propertyEscrow[escrow.propertyId] = 0;
        registry.escrowUnlock(escrow.propertyId);
        withdrawable[escrow.buyer] += amount;
        emit EscrowRefunded(escrowId);
    }

    function recentEscrows(address wallet) external view returns (uint256[] memory ids) {
        uint256[] storage records = walletEscrows[wallet];
        uint256 size = records.length > 20 ? 20 : records.length;
        ids = new uint256[](size);
        for (uint256 i; i < size; i++) ids[i] = records[records.length - 1 - i];
    }

    function _escrow(uint256 escrowId) internal view returns (Escrow storage escrow) {
        if (escrowId == 0 || escrowId > escrowCount) revert InvalidEscrow();
        escrow = escrows[escrowId];
    }

    function _authorizeUpgrade(address newImplementation) internal override onlyOwner {}
}
