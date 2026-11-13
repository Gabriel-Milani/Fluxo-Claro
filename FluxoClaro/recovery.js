import { db, isConfigured, printError } from "./supabase-client.js";
const form = document.querySelector("form");
const msg = document.getElementById("recovery-message");
const submit = document.getElementById("recovery-submit");
function status(text, error = false) {
  msg.textContent = text;
  msg.className = "msg show" + (error ? " error" : "");
}
if (!isConfigured) {
  status(
    "Configure supabase-config.js antes de usar a recuperação de senha.",
    true,
  );
  submit.disabled = true;
} else if (form.id === "recovery-form") {
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      const email = document.getElementById("email").value.trim();
      const { error } = await db.auth.resetPasswordForEmail(email, {
        redirectTo: new URL("redefinir-senha.html", location.href).href,
      });
      if (error) throw error;
      status(
        "Se esse e-mail estiver cadastrado e o serviço de e-mail estiver configurado, você receberá um link.",
      );
    } catch (err) {
      status(printError(err), true);
    } finally {
      submit.disabled = false;
    }
  });
} else {
  // Supabase troca o token de recuperacao pela sessao ao abrir o link.
  db.auth.onAuthStateChange((event) => {
    if (event === "PASSWORD_RECOVERY")
      status("Link validado. Defina sua nova senha.");
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      const password = document.getElementById("password").value;
      if (password !== document.getElementById("confirm-password").value)
        throw Error("As senhas não coincidem.");
      const { data } = await db.auth.getSession();
      if (!data.session)
        throw Error(
          "Link expirado ou inválido. Solicite outro em Recuperar senha.",
        );
      const { error } = await db.auth.updateUser({ password });
      if (error) throw error;
      status("Senha atualizada com sucesso. Você já pode acessar sua conta.");
      await db.auth.signOut();
      setTimeout(() => location.replace("entrar.html"), 1700);
    } catch (err) {
      status(printError(err), true);
    } finally {
      submit.disabled = false;
    }
  });
}
