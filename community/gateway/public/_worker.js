export default {
  fetch(request, env) {
    const url = new URL(request.url)
    if (!['/posts', '/posts/preview', '/posts/rich', '/reports', '/moderation'].includes(url.pathname)) return new Response('Not found', { status: 404 })
    return env.COMMUNITY.fetch(request)
  },
}
