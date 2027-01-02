# Agent Capsule

Open the command palette and search for Capsule. In Capsule Save or Capsule Sessions, filter recent conversations by sidebar title, message, project or ID. Pick a conversation, check the preview and confirm with Capsule Save. You can expand the session ID or the save receipt for details. Refresh the list after a busy session finishes.

Export and Inspect take a Capsule reference. Load opens a saved reference in a private session on This device. Repeating Load for the same image reuses its project and registration. The plugin imports only text and waits for your next message. Run `cap setup --pi-roam` to install the local launcher and plugin.

Setup also installs the Capsule Skill and its Recall guide in `~/.config/pi/skills/cap/` on this machine. Enable **Home folder skills** and mention `@cap` in a conversation that works here. Check `integrations.piRoamSkill` and `integrations.piRoamPlugin` separately with `cap doctor --json`. When a conversation works on another machine, it sees that machine’s skills and local history.

Pi Roam chats can include several people. To include them, select Pi Roam explicitly with `cap recall --local --harness pi-roam`.
