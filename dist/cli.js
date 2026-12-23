// The command of the operator. It works on the same folder as the relay, also while the relay runs.
import { limitsFrom } from "./limits.js";
import { Store } from "./store.js";
const USAGE = `Usage: credential <command>

  create                        make a credential for a firm and print it once
  list                          each credential with its forms; a secret is never shown
  renew <id>                    a new secret for the same firm; the old one stops at once
  end <id> [--delete-answers]   stop a firm and each of its links, and delete its forms
`;
process.umask(0o077);
const [command, id, option, ...rest] = process.argv.slice(2);
const store = new Store({ data: process.env.RELAY_DATA ?? "", limits: limitsFrom(process.env), now: Date.now });
function run() {
    if (rest.length)
        return null;
    if (command === "create" && !id)
        return store.createCredential();
    if (command === "list" && !id)
        return store.credentials().map(line).join("\n");
    if (command === "renew" && id && !option)
        return store.renewCredential(id);
    if (command !== "end" || !id || (option && option !== "--delete-answers"))
        return null;
    store.endCredential(id, { deleteAnswers: option !== undefined });
    return `The credential ${id} is ended and its forms are deleted.`;
}
function line({ id, createdAt, endedAt, forms, answersNotConfirmed }) {
    const state = endedAt ? `ended ${endedAt.slice(0, 10)}` : "active";
    return `${id}  made ${createdAt.slice(0, 10)}  ${state}  ${forms} form(s)  ${answersNotConfirmed} answer(s) not confirmed`;
}
try {
    const text = run();
    if (text === null) {
        process.stderr.write(USAGE);
        process.exitCode = 2;
    }
    else
        process.stdout.write(`${text}\n`);
}
catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
}
finally {
    store.close();
}
