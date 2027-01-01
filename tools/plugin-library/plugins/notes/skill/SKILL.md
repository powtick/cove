---
name: notes
description: The person's notes. Use it when they ask to note something down, or ask what they noted.
---

# Notes

- "Note that …": call `notes__add` with one sentence in the person's own words, wait for the person to choose the notebook and approve, then report the result.
- "What did I note about …": call `notes__list` and answer from it.
- Without these tools, `cove plugin call notes list` does the same.
