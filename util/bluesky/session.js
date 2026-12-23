// A usable Bluesky session for a user, and disconnecting it.
//
// Refreshing an expired access token, retrying once on `use_dpop_nonce` and deleting a session
// whose grant was revoked are all @atproto/oauth-client-node's own behaviour inside restore();
// this module wires it to our stores. Every request still goes through safeFetch, because the
// client comes from blueskyClientFor (util/bluesky/oauth.js → util/bluesky/client.js).
//
// Error messages from the library carry no tokens, so they are safe to log.

// The library's errors for a session that can't be used any more: the refresh was refused
// (invalid_grant, so the grant was revoked), it was revoked, or the stored value is invalid.
// The library has deleted the stored session for these already.
function isGoneError(err) {
  const { isExpectedSessionError } = require("@atproto/oauth-client-node");
  return isExpectedSessionError(err);
}

/**
 * @param {object} options
 * @param {Function} options.clientFor blueskyClientFor(userId, origin) from util/bluesky/oauth.js
 * @param {object} options.store db/bluesky.js
 */
function createBlueskySessions({ clientFor, store }) {
  if (typeof clientFor !== "function") throw new TypeError("createBlueskySessions needs clientFor");
  if (!store) throw new TypeError("createBlueskySessions needs a store");

  /**
   * The user's OAuthSession, refreshed when its access token has expired, or null when the user
   * isn't connected or the grant was revoked (the connection is then removed). Network failures
   * still throw, and leave the connection in place.
   * @param {string|number} userId
   * @param {string} origin the app's origin, which picks the client metadata (see oauth.js)
   */
  async function getBlueskySession(userId, origin) {
    const connection = await store.getConnection(userId);
    if (!connection) return null;
    const client = await clientFor(userId, origin);
    try {
      return await client.restore(connection.did);
    } catch (err) {
      if (!isGoneError(err)) throw err;
      console.error(`Bluesky session for user ${userId} is gone: ${err.message}`);
      await store.deleteConnection(userId);
      return null;
    }
  }

  /**
   * Revokes the user's token at the authorization server, best effort, then deletes the stored
   * session and the connection row whatever happened. Returns whether the user was connected.
   */
  async function disconnectBluesky(userId, origin) {
    const connection = await store.getConnection(userId);
    if (!connection) return false;
    try {
      const client = await clientFor(userId, origin);
      await client.revoke(connection.did);
    } catch (err) {
      console.error(`Bluesky token revocation failed for user ${userId}: ${err.message}`);
    }
    await store.deleteConnection(userId);
    return true;
  }

  return { getBlueskySession, disconnectBluesky };
}

module.exports = { createBlueskySessions };
