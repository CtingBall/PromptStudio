export default {
  fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname !== '/posts') return new Response('Not found', { status: 404 })
    return env.COMMUNITY.fetch(request)
  },
}
