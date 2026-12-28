for (const box of document.querySelectorAll(".body div.highlighter-rouge")) {
  const b = document.createElement("button");
  b.type = "button"; b.className = "copy"; b.textContent = "복사";
  b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(box.querySelector("pre").innerText); b.textContent = "복사됨"; }
    catch { b.textContent = "복사 실패"; }
    setTimeout(() => { b.textContent = "복사"; }, 1500);
  });
  box.append(b);
}
