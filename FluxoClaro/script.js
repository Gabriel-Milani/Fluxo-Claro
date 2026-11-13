document.querySelector(".menu")?.addEventListener("click", () => {
  const el = document.querySelector(".links");
  el.classList.toggle("open");
  document
    .querySelector(".menu")
    .setAttribute("aria-expanded", String(el.classList.contains("open")));
});
document.querySelector("#interest")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const d = new FormData(f);
  const msg = `Olá! Meu nome é ${d.get("nome")}, da organização ${d.get("organizacao")} (${d.get("tipo")}). Tenho interesse na proposta FluxoClaro. E-mail: ${d.get("email")}. Mensagem: ${d.get("mensagem") || "Gostaria de saber mais."}`;
  const result = document.querySelector("#result");
  result.textContent = "Mensagem preparada (nenhum dado foi enviado):\n" + msg;
  navigator.clipboard
    ?.writeText(msg)
    .then(() => {
      result.textContent +=
        "\n\nMensagem copiada para a área de transferência.";
    })
    .catch(() => {});
});
document.querySelectorAll("[data-demo]").forEach((btn) =>
  btn.addEventListener("click", () => {
    document
      .querySelectorAll("[data-demo]")
      .forEach((b) => b.classList.remove("selected"));
    btn.classList.add("selected");
    const water = btn.dataset.demo === "agua";
    document.querySelector("#demo-title").textContent = water
      ? "Água"
      : "Energia";
    document.querySelector("#demo-value").textContent = water
      ? "42,8 m³"
      : "1.240 kWh";
    document.querySelector("#demo-diff").textContent = water
      ? "−8,2%"
      : "−5,4%";
    document.querySelector("#demo-unit").textContent = water ? "m³" : "kWh";
    document.querySelector("#demo-alert").textContent = water
      ? "Consumo de água abaixo do mês anterior."
      : "Consumo de energia abaixo do mês anterior.";
  }),
);
