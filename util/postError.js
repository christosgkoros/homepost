// An error whose message is safe to show the user and to log (no tokens, no response bodies)
class PostError extends Error {}

module.exports = { PostError };
