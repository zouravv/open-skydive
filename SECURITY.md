# Security

**Report a vulnerability** through [GitHub's private reporting form](https://github.com/zouravv/open-skydive/security/advisories/new). Don't include real passwords, keys or private screenshots.

## How actions are checked

- The app reviews model clicks, typing and sensitive shortcuts before they run. **Never ask** removes most of these prompts.
- Moving the mouse or pressing <kbd>Esc</kbd> stops the current task.
- Text on a web page or in a document can try to mislead a model. Read each proposed action before you allow it.
- Review prompts reduce mistakes. They can't prevent all of them.

## Your data

- Hosted models receive requests and screenshots of the primary screen. Their own privacy terms apply.
- Gemini Live receives microphone audio and the screen continuously while listening.
- API keys are encrypted with your system's key store. Claude sign-in tokens are refused.
- Update checks contact GitHub. Updates are never installed automatically.
