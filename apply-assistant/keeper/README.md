# Keeper

Looks every five minutes at what the job applications need, and puts it right. Fixed rules first;
what they can't put right goes to Claude, at most twice a day.
Self-heal mends the code; this keeps the services up.

| Looked at | What it does |
|---|---|
| Job Ops, the application server, phone alerts, the tunnel, the exit for applications: running and healthy | restarts that container |
| The sites answer from outside | restarts the tunnel (when they answer inside) |
| The GitHub runner (publishes fixes), self-heal's timer, Docker | starts it |
| Self-heal's last round | tells you if it died or was cut off |
| The disk | over 80%: removes unused image layers and old build files, once a day |
| Applying: its timer runs, rounds don't keep failing | starts the timer; else a case |
| A job search and both daily backups of the last two days | a case |
| The exit: signed in, the other machine online | tells you; nothing here can fix it, and applications wait |

It acts on the second failed look in a row, at most three times in six hours for the same thing; then
it tells your phone, again after twelve hours, and when it works again. An alert that can't be sent
waits for the next look. During a deploy of this project it does nothing. Other projects' services are never touched.

**Cases** (`diagnose.py`): what is still broken after the rules is looked into by Claude, at most twice in
24 hours, once a day for the same problem, and only with room in the plan. It finds the cause from logs,
services, the exit, deploys and the code, and mends it with what's on its list: restart or make anew one
of this project's containers, restart a timer, clean the disk, start a new browser folder, pause applying.
A fault in the code is handed to self-heal, which takes it first in its next round. An exit that's offline or signed out is only told. It never gets a shell:
logs hold text from job sites, and other projects live on this server. You're told the cause and what was
done.

It can't help when the whole server or its internet is down: nothing on the server can.

- Log: `journalctl -u keeper`. Look now: `sudo systemctl start keeper`.
- Pause (before stopping something on purpose): `sudo touch /opt/keeper/pause`; `sudo rm` it after.
- Settings: `/opt/keeper/config` (`TOPIC`). `tell.sh` sends messages for self-heal and auto-apply too: `tell` for what needs the owner, `inform` for everything else, which goes to `<TOPIC>-updates` without a sound.
- Diagnose now: `sudo systemctl start keeper-diagnose`. Log: `journalctl -u keeper-diagnose`.
- Test: `bash keeper.test.sh`, `python3 diagnose_test.py`.
