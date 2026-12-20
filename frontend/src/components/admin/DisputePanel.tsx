import { Scale } from "lucide-react";
import { AgreementLookup } from "../common/AgreementLookup";
import { Card, CardTitle } from "../ui/Card";

export function DisputePanel() {
  return (
    <Card className="space-y-4">
      <CardTitle icon={<Scale className="h-4 w-4" />}>Dispute resolution</CardTitle>
      <p className="text-sm text-muted">Open an agreement by ID to review its status. The arbiter wallet can resolve an active dispute from the agreement page.</p>
      <AgreementLookup kind="escrow" />
      <AgreementLookup kind="rental" />
    </Card>
  );
}
