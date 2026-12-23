const REPO_URL = "https://github.com/christosgkoros/homepost";
const SHA = /^[0-9a-f]{7,40}$/i;

//The running commit for the footer, or null when COMMIT_SHA is unset or not a 7-40 character hex SHA
function commitInfo(sha) {
  const value = typeof sha === "string" ? sha.trim() : "";
  if (!SHA.test(value)) return null;
  return {
    sha: value,
    short: value.slice(0, 7),
    url: `${REPO_URL}/commit/${value}`,
  };
}

module.exports = { commitInfo, REPO_URL };
