const config = require("../config");

// link is the post's URL (util/publishing.js postUrl); without one only the note is posted
function post(data, link) {
  return postToMastodon(data, link);
}

function postToMastodon(data, link) {
  const note = data.note.length > 450 ? `${data.note.substring(0, 447)}...` : data.note;

  const status = link ? `${note}\n\n${link}` : note;

  const urlencoded = new URLSearchParams();
  urlencoded.append("status", status);

  const requestOptions = {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Bearer ${config.mastodon_token}`,
    },
    body: urlencoded,
    redirect: "follow",
  };

  // Log only the outcome: the response body holds the account's details
  return fetch(`${config.mastodon_host}/api/v1/statuses`, requestOptions)
    .then(async (response) => {
      if (!response.ok) {
        console.error(`Mastodon post failed: HTTP ${response.status}`);
        return;
      }
      const { id } = await response.json();
      console.log(`Posted to Mastodon: status ${id} (HTTP ${response.status})`);
    })
    .catch((error) => console.error(`Mastodon post failed: ${error.message}`));
}

module.exports = post;
