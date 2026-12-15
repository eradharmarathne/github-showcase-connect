import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/context/auth-context";
import { supabase } from "@/integrations/supabase/client";

// Commission data is limited to the tenant owner and the people listed in
// commission_viewers. The check runs on the server (can_view_commission).
export const useCommissionAccess = () => {
	const { user, profile } = useAuth();

	const { data, isLoading } = useQuery({
		queryKey: ["commission-access", user?.id, profile?.tenant_id],
		enabled: Boolean(user?.id && profile?.tenant_id),
		staleTime: 5 * 60 * 1000,
		queryFn: async () => {
			const { data, error } = await (supabase as any).rpc(
				"can_view_commission",
			);
			if (error) return false;
			return Boolean(data);
		},
	});

	return {
		canViewCommission: Boolean(data),
		loading: Boolean(user?.id && profile?.tenant_id) && isLoading,
	};
};
