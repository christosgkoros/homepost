// A browser can load an OAuth callback twice, for example when the provider's page redirects
// and also navigates. The first request uses up the state, so the repeat used to show "the link
// expired" even when connecting had worked. The session remembers the last outcome per provider;
// a repeat with the same state gets that outcome and does nothing else.
const { stateMatches } = require("../auth/github");

function rememberOutcome(session, key, state, outcome) {
  session[key] = { state, outcome };
}

// The remembered outcome when this is a repeat of the last callback, else null
function repeatedOutcome(session, key, state) {
  const done = session?.[key];
  return done && stateMatches(done.state, state) ? done.outcome : null;
}

module.exports = { rememberOutcome, repeatedOutcome };
