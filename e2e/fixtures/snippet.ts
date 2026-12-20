// The tag a site pastes. Calls before the SDK loads wait with their time.
export function snippet(writeKey: string, path = "/_e"): string {
  return `<script>
window.fluxwren=window.fluxwren||[];["track","page","identify","group"].forEach(function(m){fluxwren[m]=fluxwren[m]||function(){fluxwren.push([new Date().toISOString(),m].concat([].slice.call(arguments)))}});
</script>
<script async src="${path}/v1/sdk.js?k=${encodeURIComponent(writeKey)}"></script>`;
}
