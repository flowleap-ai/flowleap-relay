# flowleap-relay

The relay of PatLeap client forms. It holds encrypted forms and encrypted answers between the server of a firm and the browser of a person. It cannot read them.

The firm server takes no connection from the internet. It posts a form to the relay and later asks for the answer, always by its own call. The person opens the form with a link. The key is in the part of the link after `#`, which a browser does not send to a server.

- [PROTOCOL.md](PROTOCOL.md): the calls, the keys, the formats, and what the relay sees and deletes.
- `src/crypto`: the crypto for both sides, for Node and for a browser.
- `src/form`: what a form can hold, with its check. The firm server and the page use the same check.
- `src/page`: the page that the person sees. It is plain TypeScript, with no package.

## Run your own relay

You need a host with Docker, a domain name, and a proxy that ends TLS. The relay has no other service and no package to install.

1. Build the image and start it. All data is in the one volume.

   ```sh
   docker build -t flowleap-relay .
   docker run -d --name relay --restart unless-stopped --stop-timeout 60 --read-only \
     --sysctl "net.ipv4.tcp_wmem=4096 65536 262144" \
     -v relay-data:/data -p 127.0.0.1:8787:8787 -e RELAY_PROXY_HOPS=1 flowleap-relay
   ```

2. Put the proxy before it. This is a full example for Caddy, which gets the certificate by itself:

   ```
   relay.example.com {
     reverse_proxy 127.0.0.1:8787
   }
   ```

   Caddy writes no access log unless you ask for it. Turn the access log off in another proxy: it has the network addresses of the persons and the ids of the forms.

   Another proxy can have a small limit for a body: allow 27 MB. It must not add a script to a page or change its headers.

3. Check it.

   ```sh
   curl https://relay.example.com/healthz     # {"ok":true}
   ```

4. Make a credential for each firm. The command shows it one time. Give it to the firm on a safe way.

   ```sh
   docker exec relay node src/cli.ts create
   ```

The other commands of the operator:

| Command | What it does |
|---|---|
| `docker exec relay node src/cli.ts list` | Shows each credential with its forms and the answers that the firm did not confirm |
| `docker exec relay node src/cli.ts renew <id>` | Gives the firm a new secret. The old one stops at once, and the forms stay. Use it when a secret was lost or seen |
| `docker exec relay node src/cli.ts end <id>` | Stops the firm and all its links at once, and deletes its forms. It refuses while answers wait; `--delete-answers` deletes them too |

The relay stores no name with a credential. Keep your own list of who has which id.

## Settings

| Variable | Default | What it is |
|---|---|---|
| `RELAY_DATA` | `/data` in the image | The folder of the database and the files |
| `RELAY_PORT`, `RELAY_HOST` | `8787`; `127.0.0.1`, and `0.0.0.0` in the image | Where the relay listens |
| `RELAY_PROXY_HOPS` | `0` | How many of your proxies stand before the relay. With a wrong number the limits of rate count the wrong address: too low, and all persons share one limit; too high, and a caller can write its own address |
| `RELAY_FILE_BYTES` | 25 MB and the bytes of the seal (26,220,801) | The largest sealed file |
| `RELAY_BYTES_PER_CREDENTIAL` | 20 GB | The room of one firm. Each open form also takes the room of one answer (1 MB), so that an accepted form can always be answered |
| `RELAY_FREE_BYTES` | 1 GB | The free space that new forms and uploads leave on the volume, besides 1 MB for each open form |
| `RELAY_LAST_BYTES` | 100 MB | The free space that an answer leaves, so that a confirmation and a withdrawal, which make room, still work |

Each other limit in [src/limits.ts](src/limits.ts) has its variable in the same way: `filesPerLink` is `RELAY_FILES_PER_LINK`. A value that is not a whole number stops the start.

## What to know when you run it

- **One process for one volume.** The start deletes the files that a crash left half done. A second relay on the same volume would lose its open uploads.
- **Backups.** A backup keeps what the relay deletes. Make no backup of the volume, or keep it less than 7 days. If the volume is lost, the answers that the firm did not fetch are lost, and the firm sends the form again.
- **Deleted bytes.** The relay writes zeros over deleted values in its database, and it removes the files of a form, an answer or an upload. It does not write over the blocks of a file on the disk, and an SSD or a snapshot of the host can keep old blocks. What can stay is encrypted.
- **Memory.** Give the relay 512 MB. A form, an answer and a file go through it in small parts, so a slow caller holds little in the process. `scripts/flood.sh` opens 1,440 slow connections to a relay in a container of 512 MB: the process and its connections took 250 MB.
- **The setting `tcp_wmem`** in the command above limits what Linux keeps for a connection that does not read. Linux counts that memory for the container. 50 such connections took 121 MB without the setting and 12 MB with it.
- **The log** has one line of JSON for each event. It has no id, no address and no content.

  | Event | What it means |
  |---|---|
  | `started`, `stopped` | The relay started or stopped |
  | `swept` | Old forms and uploads were deleted, with their number |
  | `answers_lost` | This number of answers was deleted 7 days after the end of their forms, and the firm had not confirmed them. The firm gets the event `expired`. Ask if its server runs |
  | `clock_jumped` | The clock of the host ran ahead by more than an hour, or the relay did not run for more than an hour. This sweep deletes nothing by date; the next one, a minute later, does. Check the clock of the host |
  | `fault` | An error, with the route and the reason. The reason `disk_full` means that the volume has no space left |

- **An old copy of the volume.** It opens again the forms and links that a firm withdrew after the copy was made. A firm server closes them again by itself, but only with its next daily check (PROTOCOL.md, rule 11). So tell the firms at once. No answer that the copy has is hidden from its firm. Answers that came after the copy are lost.
- **An update.** Build the new image and start it on the same volume. A form, a file and an answer that are stored stay. An upload that is open at that moment is sent again by the person.

## Compare the page with the source

There is no build. The relay sends the files of `src/page`, `src/form` and `src/crypto` as they are here, and only puts spaces in the place of the types. So the line 40 in the browser is the line 40 here. Get the source of the version that the relay runs, and compare:

```sh
node scripts/compare.ts https://relay.example.com
```

It needs Node and no package. It names each file as `same` or `DIFFERS` with the reason, and ends with 1 when something differs. For each file it compares the status, the bytes, the content type and the headers with the rules for the browser. It follows no redirect. A header that the relay does not send is a difference too, for example `refresh`, `link` or `set-cookie`. Only the usual headers of HTTP and of a proxy are allowed; the list is in the program. Node 22.18, 24 and 26 give the same bytes.

This shows what the relay sent to you at that moment. A relay that attacks can send another page to another person. To check one visit, compare the files in the developer tools of that browser.

## The limit of the encryption

The relay cannot read what it stores. But the relay also serves the page that opens the form in the browser. A person who controls the relay can serve a changed page, and that page can read the secret of the link and the answer. The open source, a relay of your own and the strict rules of the page make this harder and easier to find. They do not make it impossible.

A changed page is not the only way. A relay that answers with a redirect gets the secret too: the browser keeps the part of the link after `#` and gives it to the page at the other address. No rule of the page can stop this, because the page never starts. `scripts/compare.ts` finds a redirect that the relay sends to everybody.

A person who gets the link can open the form and can answer it, so an answer proves only that someone had the link. The link is as secret as the e-mail that carries it.

## Work on the code

Node 22.18 or later. `npm ci`, then `npx playwright install chromium webkit firefox` for the tests in a browser.

| Command | What it does |
|---|---|
| `npm run check` | The format, the types, `dist/`, the tests and the coverage |
| `npm run build` | Writes `dist/` again. Commit it with each change of `src/` |
| `npm run format` | Formats the files |
| `npm run measure` | Measures the memory and the times of the relay on this machine |
| `npm run measure:page` | Measures the time until a form can be read, and the memory of the browser |
| `npm run pictures <folder>` | Makes a picture of each state of the page |
| `npm run compare <address>` | Compares the page of a relay with this source |
| `RELAY_DATA=./data npm start` | Starts a relay on 127.0.0.1:8787 |

`dist/` is in Git, so another program can take this repository as a pinned dependency and run no install script. It has three entries: `@flowleap/relay/crypto`, `@flowleap/relay/form`, and `@flowleap/relay/relay`, which starts a relay in a test. That relay serves the page from the `src/` of the package. The image of the relay uses `src/`, not `dist/`.

Measured on an Apple laptop with Node 26: 32 uploads of 25 MB at the same time add about 70 MB of memory. With 10,000 stored forms, a post takes about 19 ms and a poll about 2 ms. With 200 forms it is 15 ms and 2 ms.

**The coverage.** Each line and branch of the server, the crypto and the form must run in the tests in Node. The page runs in Chromium, WebKit and Firefox. In Chromium the tests count which code of `src/page` ran, and they fail when a line has code that never ran.

**The page, measured** in Chromium with the size of a phone and a processor that is 4 times slower. The page has 17 files, 34 kB with gzip.

| Network | A form with a small logo can be read after | With a logo of 100 kB |
|---|---|---|
| 3G: 400 ms, 400 kbit/s | 3.4 s | 6.1 s |
| Slow 4G: 150 ms, 1.6 Mbit/s | 1.4 s | 2.1 s |

The time for TLS and for the name of the host comes on top. A file of 25 MB adds at most about 50 MB to the memory of the script. Nine such files add about the same, because the page seals one file at a time.

The page needs a browser from about spring 2022: Safari 15.4, or a Chrome, Edge or Firefox of that time. An older one says so to the person.

## Licence

MIT, see [LICENSE](LICENSE).
