export async function onRequestGet({ params, env }) {
  if (!env.SHOPIO_IMAGES || !/^[a-f0-9-]{36}$/.test(params.id)) {
    return new Response('Not found', { status: 404 });
  }
  const data = await env.SHOPIO_IMAGES.get(params.id, 'arrayBuffer');
  if (!data) return new Response('Not found', { status: 404 });
  return new Response(data, {
    headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=600' },
  });
}
