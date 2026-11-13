import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "./supabase-config.js";
export const isConfigured =
  /^https:\/\/.+\.supabase\.co\/?$/.test(SUPABASE_URL) &&
  !SUPABASE_PUBLISHABLE_KEY.startsWith("COLE_");
export const db = isConfigured
  ? createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true,
      },
    })
  : null;
export function printError(error) {
  const message = error?.message || String(error);
  const mapping = {
    "Invalid login credentials": "E-mail ou senha incorretos.",
    "Email not confirmed": "Confirme seu e-mail para acessar.",
    "User already registered": "Este e-mail já está cadastrado.",
    email_address_not_authorized:
      "Configuração de e-mail pendente: conecte um SMTP para enviar confirmações a clientes.",
  };
  return mapping[message] || message;
}
