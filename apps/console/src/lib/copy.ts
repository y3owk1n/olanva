// B389: copies in the console opened over plain http too, where browsers keep their clipboard to themselves.
export async function copy(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  // Some browsers copy only when something is selected. A field would need the focus, which an open menu
  // or dialog takes back.
  const some = document.createElement("span");
  some.textContent = "copy";
  some.className = "fixed top-0 opacity-0 select-text";
  document.body.append(some);
  getSelection()?.selectAllChildren(some);
  let done = false;
  const give = (e: ClipboardEvent) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    e.clipboardData?.setData("text/plain", text);
    done = e.clipboardData !== null;
  };
  document.addEventListener("copy", give, true);
  const ran = document.execCommand("copy");
  document.removeEventListener("copy", give, true);
  some.remove();
  if (!ran || !done) throw new Error("the browser didn't allow copying");
}
