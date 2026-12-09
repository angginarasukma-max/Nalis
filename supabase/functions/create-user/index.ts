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
    return response({ error: "Only an active admin can create users." }, 403);
  }

  let input: { username?: string; full_name?: string; password?: string; role?: string };
  try {
    input = await request.json();
  } catch {
    return response({ error: "Request body must be valid JSON." }, 400);
  }

  if (!input || typeof input !== "object") {
    return response({ error: "Request body must be a JSON object." }, 400);
  }
  if (typeof input.username !== "string" || typeof input.full_name !== "string" ||
      typeof input.password !== "string" || typeof input.role !== "string") {
    return response({ error: "Username, full name, password, and role are required." }, 400);
  }
  const username = input.username.trim().toLowerCase();
  const fullName = input.full_name.trim();
  const password = input.password;
  const role = input.role;
  if (!username || !/^[a-z0-9._-]{3,32}$/.test(username)) {
    return response({ error: "Username must be 3-32 characters: lowercase letters, numbers, dot, underscore, or hyphen." }, 400);
  }
  if (!fullName || fullName.length > 120) {
    return response({ error: "A display name of 1–120 characters is required." }, 400);
  }
  if (!password || password.length < 8 || password.length > 128) {
    return response({ error: "Password must be 8–128 characters." }, 400);
  }
  if (!role || !["admin", "cashier", "viewer"].includes(role)) {
    return response({ error: "Role must be admin, cashier, or viewer." }, 400);
  }

  const { data: created, error: createError } = await adminClient.auth.admin.createUser({
    email: `${username}@users.nalis.invalid`,
    password,
    email_confirm: true,
    user_metadata: { username, full_name: fullName, managed_username: "true" },
  });
  if (createError) return response({ error: createError.message }, 400);

  const { error: profileUpdateError } = await adminClient
    .from("profiles")
    .update({ email: null, username, full_name: fullName, role, is_active: true })
    .eq("id", created.user.id)
    .select("id")
    .single();
  if (profileUpdateError) {
    const { error: cleanupError } = await adminClient.auth.admin.deleteUser(created.user.id);
    if (cleanupError) {
      return response({
        error: `Profile setup failed (${profileUpdateError.message}) and the new auth user could not be rolled back (${cleanupError.message}).`,
      }, 500);
    }
    return response({ error: `User setup failed: ${profileUpdateError.message}` }, 500);
  }

  return response({ created: true });
});

function response(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
