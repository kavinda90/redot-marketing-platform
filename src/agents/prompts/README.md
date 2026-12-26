# Agent prompts

One prompt per agent, named `<agent>.md`, where `<agent>` is the agent's name in `../config.json`
(characters `a-z`, `0-9` and `-`).

`runAgent` adds the output schema and the rules about `<data>` itself. Never put client input in a prompt file.
