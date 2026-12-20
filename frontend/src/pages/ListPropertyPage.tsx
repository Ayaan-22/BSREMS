import { PageHeader } from "../components/layout/PageWrapper";
import { PropertyForm } from "../components/property/PropertyForm";

export function ListPropertyPage() {
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        eyebrow="New listing"
        title={
          <>
            List a <em className="text-gradient">property</em>
          </>
        }
        description="Use your wallet to publish a listing on the configured network."
      />
      <PropertyForm />
    </div>
  );
}
