// Three throwaway posts for the previous_page / next_page arrows: a middle one
// with both arrows and a footnote, a first one with only next_page and no
// footnotes, and a plain target page that links nowhere. All hidden, so they
// stay out of the lists.
const DIR = "content/_posts";

function fixture(slug, title, subtitle, frontmatter, body) {
  return {
    path: `${DIR}/2024-01-01-${slug}.md`,
    url: `/posts/${slug}/`,
    title,
    subtitle,
    contents: [
      "---",
      `title: "${title}"`,
      `subtitle: "${subtitle}"`,
      "post_date: 2024-01-01",
      "hidden: true",
      "comments: false",
      ...frontmatter,
      "---",
      "",
      body,
      "",
    ].join("\n"),
  };
}

export const PAGER_TARGET = fixture(
  "e2e-pager-target",
  "E2E Pager Target",
  "The page the arrows point to.",
  [],
  "The opening paragraph of the target page.",
);

export const PAGER_BOTH = fixture(
  "e2e-pager-both",
  "E2E Pager Both",
  "Has both arrows.",
  [`previous_page: ${PAGER_TARGET.url}`, `next_page: ${PAGER_TARGET.url}`],
  ["A body paragraph with a footnote.[^1]", "", "Another body paragraph.", "", "[^1]: The footnote text."].join("\n"),
);

export const PAGER_NEXT_ONLY = fixture(
  "e2e-pager-next-only",
  "E2E Pager Next Only",
  "Has only a next arrow.",
  [`next_page: ${PAGER_TARGET.url}`],
  "A body paragraph and no footnotes.",
);

export const PAGER_FIXTURES = [PAGER_TARGET, PAGER_BOTH, PAGER_NEXT_ONLY];
