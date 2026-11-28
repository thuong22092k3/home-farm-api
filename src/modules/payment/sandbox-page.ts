export function sandboxPage(title: string, content: string) {
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Home Farm</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  body { margin: 0; color: #18352b; background: #f4f6ee; font: 1rem/1.55 system-ui, sans-serif; }
  .shell { width: min(100%, 68rem); margin: auto; padding: clamp(.875rem, 4vw, 3rem); }
  header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem 1rem; padding-bottom: 1rem; border-bottom: 1px solid #cdd9c9; }
  .brand { font-size: 1.35rem; font-weight: 800; letter-spacing: -.045em; }
  .demo { color: #486154; font-size: .875rem; }
  main { padding-top: clamp(1.5rem, 5vw, 3rem); animation: appear .25s ease-out both; }
  h1,h2,p,dl,dd,figure { margin: 0; }
  h1 { max-width: 28ch; font-size: clamp(1.65rem, 4vw, 2.65rem); line-height: 1.15; letter-spacing: -.045em; margin-bottom: 1.25rem; }
  h2 { font-size: 1.1rem; }
  .layout { display: grid; gap: 1rem; }
  .summary, .checkout { min-width: 0; border-radius: 1rem; padding: clamp(1rem, 3vw, 2rem); }
  .summary { background: #163e30; color: #fff; }
  .summary dt { color: #d7e7db; font-size: .875rem; }
  .summary dd { margin-top: .25rem; overflow-wrap: anywhere; }
  .summary .total { font-size: clamp(1.85rem, 4vw, 2.65rem); font-weight: 800; line-height: 1.1; font-variant-numeric: tabular-nums; letter-spacing: -.045em; }
  .deadline { margin-top: 1.25rem; padding-top: 1rem; border-top: 1px solid #648579; }
  .checkout { background: white; border: 1px solid #dce5d8; display: grid; align-content: start; gap: .9rem; }
  .checkout form { margin: 0; }
  .button { display: flex; justify-content: center; align-items: center; width: 100%; min-height: 3rem; border: 0; border-radius: .65rem; padding: .7rem 1rem; background: #246047; color: white; font: inherit; font-weight: 700; text-decoration: none; text-align: center; cursor: pointer; transition: background .15s ease, transform .15s ease; }
  .button:hover { background: #174733; }
  .button:active { transform: translateY(1px); }
  .button:focus-visible { outline: 3px solid #245e46; outline-offset: 4px; }
  figure { display: grid; justify-items: center; gap: .4rem; padding-top: .65rem; border-top: 1px solid #dce5d8; }
  .qr { display: block; width: min(100%, 13rem); height: auto; image-rendering: pixelated; }
  figcaption, .note, .result { color: #486154; font-size: .9375rem; }
  .result { max-width: 44ch; }
  .result-action { width: fit-content; margin-top: 1.25rem; }
  @media (min-width: 48rem) { .layout { grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr); align-items: start; } }
  @keyframes appear { from { opacity: 0; transform: translateY(5px); } }
  @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
</style>
</head>
<body><div class="shell">
  <header><span class="brand">Home Farm</span><span class="demo">Chế độ demo · Không phát sinh giao dịch thật.</span></header>
  <main><h1>${title}</h1>${content}</main>
</div></body></html>`;
}
