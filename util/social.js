const config = require("../config");
const { createDatePath, formatTitle } = require("./formatting");

function post(data) {
  return postToMastodon(data);
}

function postToMastodon(data) {
  const datePath = createDatePath(data.date);
  const formattedTitle = formatTitle(data.title);

  const note = data.note.length > 450 ? `${data.note.substring(0, 447)}...` : data.note;

  const status = `${note}
  
  ${config.hugo_host}/notes/${datePath}/${formattedTitle}/`;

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
