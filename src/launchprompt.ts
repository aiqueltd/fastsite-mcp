// The launch prompt: one message a site owner pastes into an AI site builder
// (Lovable, Bolt and similar) so the builder prepares the site for launch.
// The text mirrors the launch prompt published on fast.site. Keep it verbatim:
// the tests pin its SHA-256, so a change here must be a deliberate update.

import { FastsiteError } from "./api.js";

/** The address in the first line that launchPrompt(url) replaces. */
export const LAUNCH_PROMPT_PLACEHOLDER = "https://www.example.com";

export const LAUNCH_PROMPT = `My site's address is https://www.example.com. Please prepare this site for launch. Change only what is needed for the points below, keep the design and the wording on the pages as they are, and do not change how the app works for visitors.

1. Titles and descriptions: give every page its own title (under 60 characters) and its own meta description (under 155 characters), based on what that page actually shows. Add a canonical link on every page that points to that page's address on my domain.

2. Link previews: add Open Graph and Twitter card tags to every page (title, description, page URL and image). Create a share image of 1200 x 630 pixels from the site's existing logo and colours, and use it as the default image. If the framework can put these tags in the HTML the server sends, do that, and tell me if they can only be added by JavaScript in the browser.

3. Sitemap and robots.txt: create sitemap.xml listing every public page with full URLs on my domain. Leave out login, account, admin and other private pages. Create or update robots.txt so it allows all crawlers, including search engines and AI search crawlers, and points to the sitemap. Do not block any crawler unless I ask.

4. Real links: make sure all navigation, menus, buttons that go to another page and footer links are real links (<a href="/path">, or the router's link component that renders one), not click handlers on buttons or divs. Every public page should be reachable through links from the homepage.

5. Images: give every image a width and height (or a fixed aspect ratio) so the page does not jump while loading. Add loading="lazy" to images below the first screen, but not to the main image at the top of each page. Add a short, descriptive alt text to every image that shows content.

6. Image files: compress all images in the project. Convert large photos to WebP and resize them to no more than twice the largest width they are shown at. Keep the originals' look.

7. 404 page: add a clear "Page not found" page for addresses that do not exist, with a short message and a link to the homepage. If the hosting allows it, make unknown addresses return a real 404 status instead of 200, and tell me if that is not possible here.

8. Secret keys: search the whole front-end code for API keys, secret keys, tokens and passwords. Move any secret key to the server side (backend functions and the project's secrets settings) and call it from there. Publishable keys that are meant for the browser can stay, but check that the database's access rules protect the data. Do not print any key values in the chat. List every key you found and what you did with it, so I can replace any secret key that was exposed.

When you are done, give me a short list of what you changed, and a list of anything you could not do and why.`;

/** The one line a launch check report may end with when there is something to fix. */
export const LAUNCH_PROMPT_POINTER =
  "For a site built in an AI builder such as Lovable or Bolt, `launch_prompt` gives a message to paste into the builder's chat.";

const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;
const BARE_DOMAIN = /^[a-z0-9.-]+\/?$/i;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function invalid(input: string): FastsiteError {
  return new FastsiteError(
    `"${input}" is not a website address. Use a URL like https://example.com or a bare domain like example.com.`,
  );
}

/**
 * The site's address for the prompt's first line: the origin of an http(s) URL,
 * or https:// plus a bare domain. Anything else is rejected.
 */
export function siteAddress(input: string): string {
  const raw = input.trim();
  let parsed: URL;
  try {
    if (/^https?:\/\//i.test(raw)) parsed = new URL(raw);
    else if (!HAS_SCHEME.test(raw) && BARE_DOMAIN.test(raw)) parsed = new URL(`https://${raw}`);
    else throw invalid(input);
  } catch {
    throw invalid(input);
  }
  if (parsed.username || parsed.password || !DOMAIN.test(parsed.hostname)) throw invalid(input);
  return parsed.origin;
}

/** The launch prompt, with the site's address in the first line when one is given. */
export function launchPrompt(url?: string): string {
  if (url === undefined || url.trim() === "") return LAUNCH_PROMPT;
  const address = siteAddress(url);
  return LAUNCH_PROMPT.replace(LAUNCH_PROMPT_PLACEHOLDER, () => address);
}
