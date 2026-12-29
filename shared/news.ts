// ---------- News: headlines from trusted sources, summarised by MAAI ----------

/** What the sources are read for (stored). */
export type NewsFeed = 'tech' | 'saudi';
/** The tabs of the news screen: AI models is drawn from the technology stories. */
export type NewsSection = NewsFeed | 'models';

/** One story in the news section: a headline from a trusted source, with a short summary written by MAAI. */
export interface NewsItem {
  id: string;
  title: string;
  /** One sentence in the app's language (empty if MAAI could not write one). */
  summary: string;
  source: string;
  url: string;
  publishedAt: string;
  /** Other trusted sources that reported the same story. */
  alsoBy: string[];
  /** AI models tab only: one short line comparing it with its rivals or the version before (empty when the story does not say). */
  compare?: string;
}

/** A headline as read from a feed, before MAAI ranks it. */
export interface NewsRaw {
  id: string;
  section: NewsFeed;
  source: string;
  title: string;
  /** A short plain-text excerpt from the feed. */
  snippet: string;
  url: string;
  publishedAt: string;
}

export interface NewsDigest {
  /** When the sources were last read. */
  fetchedAt?: string;
  source: 'claude' | 'ranked';
  sections: Record<NewsSection, NewsItem[]>;
  /** The day's news in a few short lines (empty when MAAI could not write them). */
  brief: string[];
  /** Each trusted source and whether it could be read last time, so a broken one is easy to see. */
  sources: { name: string; section: NewsFeed; ok: boolean; items: number; error?: string }[];
  /** Hours between automatic updates. */
  everyHours: number;
}
