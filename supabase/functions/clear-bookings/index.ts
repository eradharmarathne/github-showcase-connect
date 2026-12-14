import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.50.0";

const corsHeaders = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Headers":
		"authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { ...corsHeaders, "Content-Type": "application/json" },
	});

serve(async (req) => {
	// Handle CORS preflight requests
	if (req.method === "OPTIONS") {
		return new Response(null, { headers: corsHeaders });
	}

	if (req.method !== "POST") {
		return json({ error: "Method not allowed" }, 405);
	}

	try {
		const supabaseUrl = Deno.env.get("SUPABASE_URL");
		const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
		const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
		if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceKey) {
			throw new Error("Missing Supabase configuration");
		}

		// 1. Authenticate the caller from their own access token
		const authHeader = req.headers.get("authorization") ?? "";
		const token = authHeader.replace(/^Bearer\s+/i, "");
		if (!token) {
			return json({ error: "Missing authorization" }, 401);
		}

		const authClient = createClient(supabaseUrl, supabaseAnonKey);
		const {
			data: { user },
			error: authError,
		} = await authClient.auth.getUser(token);
		if (authError || !user) {
			return json({ error: "Unauthorized" }, 401);
		}

		const { locationId } = await req.json().catch(() => ({}));
		if (typeof locationId !== "string" || !locationId) {
			return json({ error: "locationId is required" }, 400);
		}

		const admin = createClient(supabaseUrl, supabaseServiceKey);

		// 2. Resolve the location's tenant
		const { data: location, error: locationError } = await admin
			.from("locations")
			.select("id, tenant_id")
			.eq("id", locationId)
			.maybeSingle();
		if (locationError) throw locationError;
		if (!location) {
			return json({ error: "Location not found" }, 404);
		}

		// 3. Caller must be the tenant owner or a tenant admin of that tenant
		const [{ data: tenant, error: tenantError }, { data: profile, error: profileError }] =
			await Promise.all([
				admin
					.from("tenants")
					.select("id, owner_profile_id")
					.eq("id", location.tenant_id)
					.maybeSingle(),
				admin
					.from("profiles")
					.select("id, tenant_id, tenant_role, is_tenant_admin")
					.eq("id", user.id)
					.maybeSingle(),
			]);
		if (tenantError) throw tenantError;
		if (profileError) throw profileError;

		const isOwner = !!tenant && tenant.owner_profile_id === user.id;
		const isTenantAdmin =
			!!profile &&
			profile.tenant_id === location.tenant_id &&
			(profile.tenant_role === "tenant_admin" || profile.is_tenant_admin === true);

		if (!isOwner && !isTenantAdmin) {
			console.warn("clear-bookings denied", { userId: user.id, locationId });
			return json({ error: "Forbidden" }, 403);
		}

		console.log("Clearing bookings", { userId: user.id, locationId });

		// 4. Run the clear (RPC is executable by service_role only)
		const { data, error } = await admin.rpc("clear_location_bookings", {
			p_location_id: locationId,
		});
		if (error) throw error;
		if (data && data.success === false) {
			return json({ success: false, error: data.error }, 500);
		}

		return json({
			success: true,
			message: "Successfully cleared bookings",
			deletedCounts: data?.deleted_counts ?? null,
		});
	} catch (error) {
		console.error("Clear bookings error:", error);
		return json({ error: "Internal error" }, 500);
	}
});
