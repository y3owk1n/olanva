// B387: an address from the settings as the rest uses it, with no slash at the end. The console answers at the top of
// its address only. The collector may sit under a path.
export function address(name: string, value: string, top = false): string {
  const url = /^https?:\/\//i.test(value.trim()) ? URL.parse(value.trim()) : null;
  if (!url)
    throw new Error(`${name} needs https:// or http:// in front, such as https://olanva.shop.example. It is ${value}`);
  const path = url.pathname.replace(/\/+$/, "");
  if (top && path) throw new Error(`${name} can't have anything after the host. It is ${value}, so use ${url.origin}`);
  return url.origin + path;
}
