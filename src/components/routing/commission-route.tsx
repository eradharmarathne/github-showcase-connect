import { AlertTriangle } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useCommissionAccess } from "@/hooks/use-commission-access";
import { RouteLoadingState } from "./route-loading-state";

export const CommissionRoute = ({
	children,
}: {
	children: React.ReactNode;
}) => {
	const { canViewCommission, loading } = useCommissionAccess();

	if (loading) {
		return <RouteLoadingState message="Checking page access..." />;
	}

	if (!canViewCommission) {
		return (
			<div className="flex items-center justify-center min-h-[400px] p-4">
				<Alert className="max-w-md">
					<AlertTriangle className="size-4" />
					<AlertDescription className="text-center">
						You don't have permission to access this page. Please contact your
						administrator if you believe this is an error.
					</AlertDescription>
				</Alert>
			</div>
		);
	}

	return <>{children}</>;
};
