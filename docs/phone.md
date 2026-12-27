# Homepost on your phone

## Install it and share to it

Homepost is a web app you can install, whether you use the hosted one or [run it for yourself](#reach-your-local-homepost-from-your-phone).

**Android (Chrome):**

1. Open Homepost and sign in.
2. Open Chrome's menu (⋮) and choose **Add to Home screen**, then **Install**.
3. In another app, tap **Share** on a link or some text and pick **Homepost** from the share sheet. If it isn't listed, look under **More**, or open Homepost once from the home screen and try again.

Homepost opens the composer with the shared text as the body, followed by the shared link on its own line (unless the text already has it). The title stays empty, and nothing is published until you tap **Publish**. If you're signed out, you sign in first and then land in the composer with the shared text still there.

You can share photos too, up to 4 JPEG, PNG, WebP or GIF photos at a time, for example from your gallery. They go into the composer's photo slots as if you had picked them with **Add photo**, with the same size limits, and their alt text starts empty. Until you publish, the photos stay on your phone: Homepost's service worker keeps them in the browser's storage only until the composer opens (after signing in, if you need to), and deletes any it hasn't handed over within an hour. The service worker is installed the first time you open the composer, so if Homepost says it couldn't receive what you shared, share it again now that it's open.

**iPhone and iPad:** Safari can add Homepost to the home screen (**Share** > **Add to Home Screen**), but it doesn't support the Web Share Target API, so Homepost can't appear in the share sheet. Copy the text or link and paste it into the composer instead.

## Reach your local Homepost from your phone

When you run Homepost for yourself (see [Run it for yourself](../README.md#run-it-for-yourself)), it listens on `127.0.0.1:3000`, so only the computer it runs on can open it. Homepost is meant for posting from your phone, so here are two ways to reach it from there. Neither puts it on the public internet.

### Recommended: Tailscale Serve

[Tailscale](https://tailscale.com) puts your devices on a private network of their own, your tailnet. [Tailscale Serve](https://tailscale.com/kb/1312/serve) gives the computer running Homepost an HTTPS address on that tailnet, such as `https://laptop.tail1234.ts.net`, with a real certificate. Only devices signed in to your tailnet can reach it, and Homepost itself keeps listening on `127.0.0.1`.

1. Install Tailscale on the computer and on your phone, and sign in to the same tailnet on both.
2. In the [admin console](https://login.tailscale.com/admin/dns), turn on MagicDNS and HTTPS certificates, if they aren't on already.
3. On the computer, start serving Homepost:

   ```sh
   tailscale serve --bg 3000
   ```

   It prints the address, such as `https://laptop.tail1234.ts.net`. `tailscale serve status` shows it again, and `tailscale serve --https=443 off` stops it. Use `serve`, not `funnel`: Funnel would put Homepost on the public internet.

4. Set `PUBLIC_URL` to that address, with no trailing slash, and start Homepost with it:

   ```sh
   PUBLIC_URL=https://laptop.tail1234.ts.net npm start
   ```

   You can put `PUBLIC_URL=https://laptop.tail1234.ts.net` in a `.env` file in the clone instead.

5. Open the address on your phone, sign in with GitHub, and add it to your home screen.

#### The GitHub App's callback URL

GitHub only sends a sign-in back to a callback URL the GitHub App lists.

- **Before the App exists** (a fresh `.homepost-data/`): with `PUBLIC_URL` set, the App created at `/setup/local` uses the tailnet address for every URL, its callback URL included. Open `/setup/local` at the tailnet address too, so GitHub sends you back to it.
- **After the App exists**: its callback URL still names the address it was created on, such as `http://127.0.0.1:3000/auth/github/callback`, so signing in at the tailnet address fails. While `PUBLIC_URL` doesn't match it, `/settings` and the sign-in page say so and link to the App's settings on github.com. There, under **Callback URL**, add `https://laptop.tail1234.ts.net/auth/github/callback` (your address) and save. Once you sign in at the new address, Homepost notes the new callback URL and the notice goes away.

#### What changes with an HTTPS `PUBLIC_URL`

- The session cookie is `Secure`: browsers only send it over HTTPS. Sign in at the tailnet address, from the computer as well as the phone; signing in at `http://127.0.0.1:3000` no longer works while `PUBLIC_URL` is set.
- Bluesky works only at `http://127.0.0.1` and `http://[::1]` without a Bluesky key, so it isn't offered at the tailnet address.

### Alternative: your local network

To reach Homepost from devices on the same Wi-Fi without Tailscale, make it listen on every interface:

```sh
HOST=0.0.0.0 npm start
```

Then open `http://<your computer's local IP>:3000` on your phone, such as `http://192.168.1.20:3000`, and add `http://192.168.1.20:3000/auth/github/callback` to the GitHub App's callback URLs, as above. Leave `PUBLIC_URL` empty, or set it to that `http://` address.

This is less safe than Tailscale Serve:

- **It is plain HTTP.** Your session cookie, the notes you write and everything else you type travel unencrypted, so anyone on the network who can watch its traffic can read them, and could take over your session.
- **Anyone on the Wi-Fi can reach the sign-in page.** They still need a GitHub account the App allows (only its owner, by default), but nothing else stands in their way, on a café's or a hotel's network as much as on your own.

Use it only on a network you trust, and stop the server, or start it without `HOST`, when you're done.

### Out of scope

Putting Homepost on the public internet, and tunnels other than Tailscale. To host it for others, see [Hosting it for others](development.md#hosting-it-for-others).
