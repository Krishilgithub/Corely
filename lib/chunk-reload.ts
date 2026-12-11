/**
 * After a deploy, a tab opened on the previous version can ask for a script file the new version
 * no longer serves (or doesn't serve yet). Next.js then shows "Application error: a client-side
 * exception has occurred". This inline script, run before any app code, reloads the page once
 * instead, so the person gets the new version. It reloads at most once every 30 seconds per tab,
 * so a file that is really missing still shows the error rather than reloading forever.
 *
 * Plain ES5 in a string: it is inlined in the root layout's <head> (the CSP allows inline scripts).
 */
export const CHUNK_RELOAD_SCRIPT = `(function(){
var KEY="corely-chunk-reload",WAIT=30000;
function reloadOnce(){try{var last=+sessionStorage.getItem(KEY)||0;if(Date.now()-last<WAIT)return;sessionStorage.setItem(KEY,String(Date.now()));}catch(e){}location.reload();}
function isChunkText(s){return /ChunkLoadError|Loading (CSS )?chunk [\\w-]+ failed/.test(s||"");}
window.addEventListener("error",function(e){var t=e&&e.target;
if(t&&t.tagName==="SCRIPT"&&/\\/_next\\/static\\//.test(t.src||"")){reloadOnce();return;}
if(isChunkText(e&&e.message)||isChunkText(e&&e.error&&(e.error.name+" "+e.error.message)))reloadOnce();},true);
window.addEventListener("unhandledrejection",function(e){var r=e&&e.reason;if(r&&isChunkText(r.name+" "+r.message))reloadOnce();});
})();`;
