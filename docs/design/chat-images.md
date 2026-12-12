# Images in the chat

12 December 2026 · Kim Granlund

You can paste an image into the chat's message box, drop one on the composer, or pick one with the **Image…** button. It waits as a thumbnail chip beside the selection chip, with × to leave it out, and goes with your next message. Use it for a sketch or a specimen scan ("draw a g like this one", "match this terminal"), a reference glyph to compare with the canvas, or a screenshot. The Problems report form takes pasted screenshots too.

Kim asked for it on 12 December 2026 ("would it be possible to support pasting an image into the chat?").

## How it works

1. **On the device.** `prepareImage` (`src/agent/images.js`) decodes the file, shrinks it so its long edge is at most 1,568 px, and encodes it as PNG and as JPEG at quality 0.9, keeping the smaller. A flat sketch or screenshot usually stays PNG, and a photo becomes JPEG. The original bytes are never sent, so a photo's metadata (camera, GPS) stays on the device, and a GIF is sent as its first frame, which is all the API reads. The type comes from the file's first bytes, not its name or the browser's claim, so an SVG, HEIC or BMP, or a renamed text file, is refused. A file over 40 MB is refused before it is decoded, and one still over 3 MB after shrinking is refused with a message.
2. **Named by hash.** Each image is named by the SHA-256 of the bytes that are sent (`sha256:<64 hex>`). Pasting the same picture twice adds it once.
3. **In the composer.** The chips are a Solid component (`src/ui/chatImages.js`) over a plain draft (`createImageDraft`). A message carries up to four images. A paste that holds an image adds the image (a file copied in Finder also carries its name as text); a paste of text alone stays text. Any file dropped on the composer is taken, so the browser never opens it and leaves the page; one that is not an image gets a message. Commands (`>` lines and `/command`) leave the images waiting for the next message to the agent.
4. **To the model.** `chat.send(text, { images })` puts each image as a base64 `image` block ahead of the words, after the skill catalog, as the vision guide advises. A message may be images alone. The image stays in the chat history, so later calls in the same chat still see it. A chat holds 20 images and 24 MB of them in base64, and send refuses more before anything is sent. If the turn fails, is refused or is stopped, the chat keeps nothing, so the images go back to the composer to send again.
5. **Through the gateway.** The gateway accepts `image` blocks in user messages only, with a `base64` source, one of the four media types, base64 with no line breaks, at most 4,194,304 characters (`limits.maxImageBase64Chars`, the page's 3 MB limit encoded) and at most 20 images in the conversation. It refuses `url` and `file` sources, any key on the block or its source beyond `type`, `source`, `media_type` and `data`, and an image in an assistant message. A tool result now holds text only, so neither an image nor a document with a `url` source can ride in one. The request cap rose from 2 MB to 32 MB, as every call sends the whole chat again, images included, but everything besides the images' data keeps the old 2 MB budget (`limits.maxTextBytes`). The API key stays in the gateway.
6. **In the log and the script.** The log shows the images as thumbnails under the message. The script (Changes tab, `chat.script()`) gets a comment line before the request's tool calls: `# image sha256:… attachments/<hash>.png 1568x1176`. `runCommand` treats any line starting with `#` as a comment, so a transcript still replays as a script. An image changes no geometry, so it has no command.
7. **In the project.** Each image in a kept turn goes on a shelf (`createImageShelf`), and the next save writes it once to `attachments/<sha256>.<ext>` in the `.stemma` folder, in OPFS and in a linked folder or zip like every other file. Opening another project starts the shelf over for it: images sent before stay for problem reports, but are never written into the project opened after.
8. **In a problem report.** Each chat turn in `stemma.report/1` lists its images as `{ ref, type, width, height, bytes }`, never the pixels. Ticking **Include the chat's images** adds their bytes to the JSON under `images[]` (`source: "chat"`). Screenshots pasted or dropped into the form, or picked with "pick a file", join as `source: "report"`, up to four. Export all carries the chat's images. The preview shows each image's size instead of its base64, and the GitHub issue text and link only say how many images are in the JSON, since a URL can't carry them.

## Limits and cost

From the Claude API vision guide, checked 12 December 2026:

| API limit | Value | Stemma |
|---|---|---|
| Formats | JPEG, PNG, GIF, WebP | the same four, checked from the bytes |
| Size per image | 10 MB, base64-encoded | 3 MB before encoding (4 MB encoded) |
| Dimensions | 8000 × 8000 px; more than 20 images in a request gets a stricter limit | long edge 1,568 px; 20 images per chat |
| Images per request | 600 (100 on 200k-context models) | 20 per chat, 4 per message |
| Request size | 128 MB | 32 MB at the gateway: 24 MB of images per chat, 2 MB of everything else |
| Resolution | Claude 4.7 and later read up to 2,576 px and 4,784 visual tokens; others 1,568 px | 1,568 px, so no model shrinks it again |
| Cost | ⌈width / 28⌉ × ⌈height / 28⌉ visual tokens | at most 3,136 tokens, about 1.3 US cents on Opus 5.5 at $4 per million input tokens |

The chip's tooltip says the format, size and token cost of what will be sent.

## Checks

- `test/images.test.js`: fitting and token cost against the guide's table, base64, the type from the bytes, hashing, the draft and the shelf; the chat's image blocks, their order, the script's comment line and its replay; an image-only message, four per message, twenty and 24 MB per chat refused before anything is sent; a failed turn leaving no image line in the script; the shelf starting over when another project opens; every gateway refusal (including a document with a `url` inside a tool result and words over 2 MB), and that the gateway's limits hold the page's; a save writing `attachments/` once; and the report with images, which passes the schema, keeps bytes out of the issue text and link, and fails the schema without `data` (the negative control).
- `scripts/chat-images-smoke.cjs` (in Chromium, light and dark): a 4000×3000 paste and a drop become chips, the large one shrunk to 1568×1176; × removes one; a send that fails puts the image back in the composer; Send posts one base64 image block ahead of the words; the log and the script show it; a save writes it to the project's OPFS folder; the report form lists it, carries its bytes only when ticked, takes a pasted screenshot and passes the schema; and text keeps 4.5:1 contrast.
- `evals/agent.json`, case `image-width-from-spec`: a spacing spec card (`evals/images/n-width-spec.png`) says the n is 612 units wide in Light, and the request is "Set the n's width to what this spacing spec says." The assertion reads the n's advance width, so it checks geometry, and 612 can't be guessed. Live on 12 December 2026 with `claude-opus-5-5` at effort `medium`, it passed 3 of 3 runs (`evals/runs/2026-12-12-image-medium.json`, $0.14 in all). With the image left out, the agent asked what the spec says and the case failed, so the case needs the image to pass.

## Follow-up: trace over an image

Not in this slice. An image sent in the chat could be placed on the canvas as a background layer to trace over: a `trace` command addressed by the image's hash (`trace sha256:… --glyph g --master Light`), so it has a CLI spelling and replays, with the placement (scale, offset, opacity) kept in the glyph's lib under a `com.stemma.*` key and the bytes in `attachments/`.

## Decisions

- **2026-12-12. Images are sent as base64, not through the Files API.** The Files API would keep requests small, but it needs the key to upload, so the page couldn't do it without another gateway route, and a file id would tie the chat to one API account. Base64 keeps the gateway stateless; the 20-image cap and on-device shrinking keep each request well under the limits.
- **2026-12-12. The page shrinks images to 1,568 px on the long edge.** That is the standard tier's limit, so no model resizes them again, and it caps an image at 3,136 visual tokens. Every model in `gateway/config.json` reads up to 2,576 px; that would cost up to 4,784 tokens per image for detail a sketch rarely needs.
- **2026-12-12. An image is referenced by the SHA-256 of the bytes sent, stored at `attachments/<sha256>.<ext>` in the project, and written in the script as a comment line.** An image is input, not an edit, so it gets no command now; `#` lines are comments in every script. The trace follow-up will address images by the same hash.
- **2026-12-12. Twenty images per chat.** The whole chat is sent on every call, and above 20 images the API applies a stricter per-image size limit, so the page refuses the 21st before sending and says to start a new chat; the gateway holds the same limit.
- **2026-12-12. Images are always re-encoded (after Fable's review).** Keeping an original that needed no shrinking saved a little quality but sent its EXIF metadata, GPS included, to the API, the project and reports.
- **2026-12-12. Report images go in the JSON only.** The chat's images are listed by hash in every report, their bytes only when ticked, and pasted screenshots always; the GitHub link and issue text never carry bytes.

## Sources

Checked 12 December 2026.

- [Vision](https://platform.claude.com/docs/en/build-with-claude/vision), Claude docs: formats, the 10 MB per-image limit, 8000 × 8000 px, the stricter limit above 20 images, 600 images per request, the 128 MB request limit, the resolution tiers (2,576 px and 4,784 visual tokens for Claude 4.7 and later, 1,568 px otherwise), the token formula, images before text, and the warning that heavy compression hurts.
- Claude API reference bundled with Claude Code (cached 3 November 2026): the base64 image block shape and Opus 5.5's $4 per million input tokens.
