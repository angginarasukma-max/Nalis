import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return response({ error: "Method not allowed." }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return response({ error: "Supabase function environment is incomplete." }, 500);
  }

  const authorization = request.headers.get("Authorization");
  if (!authorization) return response({ error: "Authentication required." }, 401);

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false },
  });
  const { data: authData, error: authError } = await userClient.auth.getUser();
  if (authError || !authData.user) return response({ error: "Invalid session." }, 401);

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  });
  const { data: profile, error: profileError } = await adminClient
    .from("profiles")
    .select("role,is_active")
    .eq("id", authData.user.id)
    .single();
  if (profileError || profile?.role !== "admin" || !profile.is_active) {
    return response({ error: "Only an admin can invite users." }, 403);
  }

  let input: { email?: string; role?: string };
  try {
    input = await request.json();
  } catch {
    return response({ error: "Request body must be valid JSON." }, 400);
  }
  const email = input.email?.trim().toLowerCase();
  const role = input.role;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return response({ error: "A valid email is required." }, 400);
  }
  if (!role || !["admin", "cashier", "viewer"].includes(role)) {
    return response({ error: "Role must be admin, cashier, or viewer." }, 400);
  }

  const { data: invited, error: inviteError } = await adminClient.auth.admin.inviteUserByEmail(email);
  if (inviteError) return response({ error: inviteError.message }, 400);

  const { error: roleError } = await adminClient
    .from("profiles")
    .update({ role, is_active: true })
    .eq("id", invited.user.id);
  if (roleError) {
    return response({ error: `User invited, but role update failed: ${roleError.message}` }, 500);
  }
  return response({ invited: true });
});

function response(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
