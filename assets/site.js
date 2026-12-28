{
  const el = (id) => document.getElementById(id);
  if (el("lab")) {
    const on = { u: false, n: false };
    const draw = () => {
      el("flags").textContent = "-Ur" + (on.u ? "u" : "") + (on.n ? "n" : "");
      for (const [k, ns] of [["u", "uts"], ["n", "net"]]) {
        el("opt-" + k).setAttribute("aria-pressed", on[k]);
        el(ns + "-old").classList.toggle("on", !on[k]);
        el(ns + "-new").classList.toggle("on", on[k]);
        el("r-" + k).textContent = on[k] ? "성공" : "거부";
        el("r-" + k).classList.toggle("ok", on[k]);
      }
    };
    for (const k of ["u", "n"]) el("opt-" + k).addEventListener("click", () => { on[k] = !on[k]; draw(); });
  }
  for (const pre of document.querySelectorAll(".body pre")) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "copy"; b.textContent = "복사";
    b.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(pre.innerText); b.textContent = "복사됨"; }
      catch { b.textContent = "복사 실패"; }
      setTimeout(() => { b.textContent = "복사"; }, 1500);
    });
    const box = pre.closest(".highlighter-rouge") || pre.parentNode;
    if (box.classList.contains("highlighter-rouge")) { box.classList.add("codebox"); box.append(b); }
  }
}
