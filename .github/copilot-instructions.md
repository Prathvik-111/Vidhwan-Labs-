# Copilot instructions

For frontend work, use the practices of the [frontend-web-dev plugin](https://github.com/github/awesome-copilot/tree/main/plugins/frontend-web-dev), adapted to this repository:

- Follow the existing React and Vite architecture, component patterns, and styling conventions. Check the installed versions before using framework features; this project currently uses React 18.
- Build responsive, accessible interfaces with semantic HTML, keyboard support, and clear loading, empty, and error states where relevant.
- Preserve existing routing, localization, and product behavior. Reuse existing components and dependencies rather than introducing new abstractions or packages without need.
- Keep performance and maintainability in mind, including appropriate React state and effects.
- Add or update focused tests for frontend behavior and run the relevant project checks. Use Playwright MCP commands only when that MCP tool is available.

These frontend-specific instructions apply to UI tasks; for backend, database, or infrastructure work, follow the relevant existing project patterns instead.
