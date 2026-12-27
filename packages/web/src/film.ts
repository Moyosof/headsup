// The place for the film near the top of the page. While FILM_LINK is empty the page has no film section
// at all. To show it, paste the YouTube link here and build again.
export const FILM_LINK: string = 'https://youtu.be/jWPOIZrCRmk';

/** The video's id from any normal YouTube link. */
export function filmId(link: string): string {
  const url = new URL(link);
  const host = url.hostname.replace(/^(www|m)\./, '');
  const id =
    host === 'youtu.be'
      ? url.pathname.slice(1)
      : host === 'youtube.com'
        ? (url.searchParams.get('v') ?? /^\/(?:embed|shorts)\/([^/]+)/.exec(url.pathname)?.[1])
        : undefined;
  if (!id || !/^[\w-]{11}$/.test(id)) throw new Error(`Not a YouTube video link: ${link}`);
  return id;
}

/** Nothing is asked of YouTube until the button is pressed. See main.js. */
export function filmSection(link: string): string {
  if (!link) return '';
  return `<section id="film" class="cut"><h2>See it happen.</h2><div class="screen"><button type="button" data-film="${filmId(link)}"><b>Play the film</b><span>94 seconds. Opens a YouTube player here.</span></button></div></section>\n`;
}
