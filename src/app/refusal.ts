// The page for a refused plain form post. A route cannot return a React page with its own status, or link to the
// built stylesheet, so the few values used here are copied from globals.css: change both together.
const TITLES = {
  400: 'This request could not be read',
  401: 'You need to sign in',
  403: 'This was not allowed',
  404: 'Client not found',
  503: 'The database did not answer',
};

const STYLE = `
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: #ffffff; color: #1f1f1f; font: 16px/1.5 sans-serif; overflow-wrap: anywhere; }
main { max-width: 452px; margin: 0 auto; padding: 64px 16px 16px; }
img { display: block; margin-bottom: 24px; }
h1 { font-size: 28px; font-weight: 600; line-height: 1.25; margin: 0 0 8px; }
a { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; max-width: 100%;
  padding: 8px 12px; border: 1px solid #d3141c; border-radius: 8px; background: #d3141c; color: #ffffff;
  font-weight: 500; text-decoration: none; }
:focus-visible { outline: 3px solid #1f6feb; outline-offset: 2px; }
@media (min-width: 760px) {
  body { font-size: 15px; }
  h1 { font-size: 32px; }
  main { padding: 64px 32px 32px; }
}`;

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (text: string) => text.replace(/[&<>"']/g, (character) => ENTITIES[character]!);

export function refusal(
  status: keyof typeof TITLES,
  message: string,
  back: { href: string; label: string },
  title: string = TITLES[status],
): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<img src="/redot-logo.png" alt="Redot" width="120" height="48">
<h1>${title}</h1>
<p>${escape(message)}</p>
<p><a href="${escape(back.href)}">${escape(back.label)}</a></p>
</main>
</body>
</html>
`;
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}
