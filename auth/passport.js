// The session keeps only the user's id; the rest is loaded from the users table on each request
function configurePassport(passport, users) {
  passport.serializeUser((user, done) => done(null, user.id));

  passport.deserializeUser(async (id, done) => {
    try {
      // A missing user (deleted, or an old session from before GitHub sign-in) signs out
      done(null, (await users.findById(id)) || false);
    } catch (err) {
      done(err);
    }
  });

  return passport;
}

module.exports = { configurePassport };
