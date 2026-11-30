/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The paper opportunity board: the candidates `discover_opportunities` returns while no live
 * research connector finds real ones, and the material the scripted runtime narrates.
 *
 * Every figure is sized for the $1,000 paper account under the default policy: a stake at or
 * under $50 runs on the agent's own authority, a larger one waits for the user, and a worst case
 * stays under the $50 daily loss limit by a stated stop (a capped ad budget, a stop price, a
 * resale floor). Returns are per cycle of the paper market, so the edge `p·return − (1−p)·loss`
 * is what a strategy earns there on average, and a few are deliberately thin so the agent has
 * something to decline.
 *
 * The entries that name a `venue` are the ones real money can run: parking idle cash in
 * digital-dollar savings, and small Ether and Bitcoin positions with a stop. A live treasury is
 * offered only those; on paper they run on the paper market's simulation of the venue, so the demo
 * shows the same plan the live agent follows.
 * @module
 */
import type { Cents, StrategyCategory, VenueId } from '../types.ts';
import type { ScreenshotVariant } from './art.ts';

/** A role a specialist on this opportunity plays. */
export type Specialist = 'researcher' | 'analyst' | 'risk' | 'executor' | 'builder';

/** One candidate on the board. */
export interface Opportunity {
  key: string;
  name: string;
  category: StrategyCategory;
  hypothesis: string;
  /** Where it was found, as the scout says it. */
  source: string;
  /** The connector that would run it outside a venue, for an entry that names none. */
  connector?: string;
  /** The venue it runs through, which is what lets real money run it. */
  venue?: VenueId;
  /** Suggested stake. */
  stakeCents: Cents;
  expectedReturnCents: Cents;
  maxLossCents: Cents;
  probabilityOfSuccess: number;
  /** The stop that bounds the worst case, in words. */
  stop: string;
  /** The screenshot the scout keeps. */
  evidence: { variant: ScreenshotVariant; host: string; title: string; figure: string; lines: string[] };
  /** What the scout reports while it works, in order. */
  scouting: string[];
  /** The specialist who builds or runs it, when it needs one beyond research. */
  maker?: { role: Specialist; name: string; steps: string[] };
  /** Words a user might use for it. */
  keywords: string[];
}

/** The board. */
export const OPPORTUNITIES: readonly Opportunity[] = [
  {
    key: 'usdc-savings',
    name: 'Idle cash in digital-dollar savings',
    category: 'yield',
    venue: 'usdc-yield',
    hypothesis: 'Cash waiting between strategies earns about 5% a year in audited USDC savings vaults on Base, and comes back any time.',
    source: 'On-chain savings vaults, Base',
    stakeCents: 15_000,
    expectedReturnCents: 300,
    maxLossCents: 60,
    probabilityOfSuccess: 0.97,
    stop: 'withdrawable any time; out if the vault rate drops under 3%',
    evidence: {
      variant: 'dashboard',
      host: 'vaults.base/usdc',
      title: 'USDC savings vaults on Base, 7-day rate',
      figure: '5.1%',
      lines: ['7-day rate', 'Vault deposits', 'Audits on file'],
    },
    scouting: ['Comparing USDC savings vaults on Base', 'The audited vaults pay 4.6–5.4% a year', 'Deposits and withdrawals settle in one block'],
    keywords: ['yield', 'safe', 'cash', 'savings', 'interest', 'park', 'usdc', 'dollar', 'stable'],
  },
  {
    key: 'eth-swing',
    name: 'Small Ether position with a stop',
    category: 'markets',
    venue: 'swap-eth',
    hypothesis: 'Ether has held its 30-day trend with funding near flat; a small position with a 12% stop takes part of the move without betting the treasury.',
    source: 'ETH/USDC on Base',
    stakeCents: 4_000,
    expectedReturnCents: 900,
    maxLossCents: 500,
    probabilityOfSuccess: 0.52,
    stop: 'sold back to USDC 12% below entry',
    evidence: {
      variant: 'market',
      host: 'markets.base/eth-usdc',
      title: 'ETH/USDC, 30 days',
      figure: '+4.2%',
      lines: ['30-day trend', 'Funding rate', 'Pool depth $48M'],
    },
    scouting: ['Reading the ETH/USDC pools on Base', 'Ether is 4.2% above its 30-day average', 'Pool depth keeps a $40 swap under 0.05% slippage'],
    keywords: ['ether', 'eth', 'crypto', 'swap', 'market', 'trading', 'invest'],
  },
  {
    key: 'btc-swing',
    name: 'Small Bitcoin position with a stop',
    category: 'markets',
    venue: 'swap-btc',
    hypothesis: 'Bitcoin swings less than Ether; a small cbBTC position with a 10% stop is a measured way to hold some of it.',
    source: 'cbBTC/USDC on Base',
    stakeCents: 4_000,
    expectedReturnCents: 700,
    maxLossCents: 400,
    probabilityOfSuccess: 0.54,
    stop: 'sold back to USDC 10% below entry',
    evidence: {
      variant: 'market',
      host: 'markets.base/cbbtc-usdc',
      title: 'cbBTC/USDC, 30 days',
      figure: '+2.8%',
      lines: ['30-day trend', 'Realized volatility', 'Pool depth $61M'],
    },
    scouting: ['Reading the cbBTC/USDC pools on Base', 'Bitcoin is 2.8% above its 30-day average with lower volatility than Ether', 'A $40 swap moves the pool by under 0.03%'],
    keywords: ['bitcoin', 'btc', 'crypto', 'swap', 'market', 'trading', 'invest'],
  },
  {
    key: 'notion-budget',
    name: 'Notion budget planner template',
    category: 'digital_products',
    hypothesis: 'Budget templates under $15 with fewer than 10 competitors sell 3–6 copies a week with light promotion.',
    source: 'Gumroad Discover, Productivity',
    connector: 'gumroad',
    stakeCents: 4_000,
    expectedReturnCents: 5_500,
    maxLossCents: 2_400,
    probabilityOfSuccess: 0.62,
    stop: 'ad spend capped at $24, paused if no sale in 5 days',
    evidence: {
      variant: 'storefront',
      host: 'gumroad.com/discover?query=budget',
      title: 'Zero-Based Budget Planner',
      figure: '$12',
      lines: ['1,284 sales · 4.8 rating', 'Top 3 listings average $14', 'Few results for "couples"'],
    },
    scouting: ['Scanning Gumroad Discover for productivity templates', 'Pulled 64 listings, 11 under $15 with 500+ sales', 'Gap: no couples or freelancer variants in the top 40'],
    maker: { role: 'builder', name: 'Template Builder', steps: ['Drafting the planner layout in Notion', 'Writing the listing copy and 4 preview images'] },
    keywords: ['notion', 'template', 'digital', 'gumroad', 'product'],
  },
  {
    key: 'canva-realtor',
    name: 'Canva social templates for realtors',
    category: 'digital_products',
    hypothesis: 'Agents buy branded post packs before spring listings; Etsy search shows demand outrunning fresh supply.',
    source: 'Etsy search trends',
    connector: 'shopify',
    stakeCents: 3_000,
    expectedReturnCents: 4_200,
    maxLossCents: 1_800,
    probabilityOfSuccess: 0.55,
    stop: 'listing and ads capped at $18',
    evidence: {
      variant: 'listing',
      host: 'etsy.com/search?q=realtor+canva',
      title: 'Realtor Instagram Pack (60)',
      figure: '$9.50',
      lines: ['Search volume +38% vs. last month', '212 reviews on the leader', 'Most packs last updated 2024'],
    },
    scouting: ['Reading Etsy search results for realtor templates', 'Leader has 212 reviews but dated designs', 'Estimating 2–4 sales a week at $9.50'],
    maker: { role: 'builder', name: 'Design Builder', steps: ['Laying out 60 post templates', 'Exporting previews for the listing'] },
    keywords: ['canva', 'etsy', 'template', 'design', 'realtor', 'digital'],
  },
  {
    key: 'transcript-cleanup',
    name: 'AI-assisted transcript cleanup gigs',
    category: 'services',
    hypothesis: 'Podcasters pay $25–60 for cleaned, chaptered transcripts; an agent delivers in minutes with a human-quality pass.',
    source: 'Freelance marketplace listings',
    connector: 'upwork',
    stakeCents: 2_500,
    expectedReturnCents: 4_000,
    maxLossCents: 1_500,
    probabilityOfSuccess: 0.68,
    stop: 'proposal credits and tooling only',
    evidence: {
      variant: 'page',
      host: 'freelance.example/jobs?q=transcript',
      title: '14 open transcript jobs today',
      figure: '$25–60',
      lines: ['"Clean up 3 episodes, add chapters"', 'Median budget $40, 6 proposals each', 'Turnaround asked: 48 hours'],
    },
    scouting: ['Searching freelance boards for transcript work', '14 open jobs, median budget $40', 'Competition is light: 6 proposals per job'],
    maker: { role: 'executor', name: 'Delivery Agent', steps: ['Drafting 3 tailored proposals', 'Preparing a sample chaptered transcript'] },
    keywords: ['freelance', 'gig', 'transcript', 'service', 'upwork', 'work'],
  },
  {
    key: 'data-labeling',
    name: 'Image labeling batches',
    category: 'services',
    hypothesis: 'Bounding-box batches pay per item; a pre-labeling pass with human review clears them at 3x the usual rate.',
    source: 'Data-labeling platform queue',
    connector: 'upwork',
    stakeCents: 1_200,
    expectedReturnCents: 2_500,
    maxLossCents: 1_200,
    probabilityOfSuccess: 0.72,
    stop: 'tooling fee only, no batch accepted without a qualification pass',
    evidence: {
      variant: 'dashboard',
      host: 'labeling.example/queue',
      title: 'Open batches: retail shelf images',
      figure: '$0.08',
      lines: ['Pay per box', 'Batches open', 'Accuracy needed'],
    },
    scouting: ['Checking the labeling queue', '9 retail-shelf batches open at $0.08 per box', 'Qualification test needs 95% accuracy'],
    keywords: ['data', 'labeling', 'gig', 'service', 'annotation', 'work'],
  },
  {
    key: 'fed-hold',
    name: 'Fed holds in December (YES)',
    category: 'prediction',
    hypothesis: 'The market prices a December hold at 71¢; futures and recent speeches put it near 80%.',
    source: 'Prediction market, Economics',
    connector: 'prediction',
    stakeCents: 6_000,
    expectedReturnCents: 2_400,
    maxLossCents: 2_500,
    probabilityOfSuccess: 0.78,
    stop: 'stop at 52¢ caps the loss near $25',
    evidence: {
      variant: 'market',
      host: 'predictions.example/fed-december',
      title: 'Will the Fed hold rates in December?',
      figure: '71¢',
      lines: ['Volume $2.4M', 'Model: 80%', 'Resolves Dec 17'],
    },
    scouting: ['Scanning economics markets for mispricing', 'December hold trades at 71¢ on $2.4M volume', 'Rate futures imply about 80%'],
    keywords: ['prediction', 'market', 'fed', 'rates', 'bet', 'event'],
  },
  {
    key: 'box-office',
    name: 'Opening weekend above $90M (YES)',
    category: 'prediction',
    hypothesis: 'Presales tracking points to a 47% chance of a $90M+ opening; the market says 38¢.',
    source: 'Prediction market, Culture',
    connector: 'prediction',
    stakeCents: 3_000,
    expectedReturnCents: 4_500,
    maxLossCents: 3_000,
    probabilityOfSuccess: 0.47,
    stop: 'small position, the whole stake is the worst case',
    evidence: {
      variant: 'market',
      host: 'predictions.example/opening-weekend',
      title: 'Opening weekend above $90M?',
      figure: '38¢',
      lines: ['Volume $310k', 'Model: 47%', 'Resolves Sunday'],
    },
    scouting: ['Reading culture markets', 'Presale tracking is 12% ahead of comparable releases', 'Market 38¢ against a 47% estimate'],
    keywords: ['prediction', 'market', 'movie', 'box office', 'bet', 'event'],
  },
  {
    key: 'keyboard-arb',
    name: 'Refurbished keyboard resale',
    category: 'commerce',
    hypothesis: 'Refurbished mechanical keyboards list 25–35% under recent sold prices; buying two and relisting clears the fees.',
    source: 'Marketplace listings vs. sold comps',
    connector: 'shopify',
    stakeCents: 9_000,
    expectedReturnCents: 2_600,
    maxLossCents: 2_200,
    probabilityOfSuccess: 0.64,
    stop: 'resale floor at cost minus $22',
    evidence: {
      variant: 'listing',
      host: 'marketplace.example/keyboards?refurb=1',
      title: 'Refurb 75% mechanical keyboard',
      figure: '$45',
      lines: ['Sold comps median $68', '2 listings under $50 today', 'Fees and shipping ~$9'],
    },
    scouting: ['Matching keyboard listings against sold comps', 'Two listings at $45, sold median $68', 'Net margin after fees about $13 each'],
    maker: { role: 'executor', name: 'Listing Agent', steps: ['Checking seller history on both listings', 'Drafting the relisting with photos'] },
    keywords: ['arbitrage', 'resale', 'flip', 'commerce', 'listing', 'marketplace'],
  },
  {
    key: 'desk-affiliate',
    name: 'Standing-desk comparison page',
    category: 'digital_products',
    hypothesis: 'A focused comparison of five desks ranks for long-tail searches and earns affiliate commissions within weeks.',
    source: 'Search results, home office',
    connector: 'github',
    stakeCents: 3_500,
    expectedReturnCents: 4_800,
    maxLossCents: 3_500,
    probabilityOfSuccess: 0.45,
    stop: 'domain and hosting only, no paid traffic',
    evidence: {
      variant: 'page',
      host: 'search.example/?q=best+standing+desk+small+apartment',
      title: 'best standing desk small apartment',
      figure: '8% fee',
      lines: ['Top results are 2+ years old', 'Affiliate commission 8% on ~$400', 'Low-authority sites in positions 3–7'],
    },
    scouting: ['Reading search results for home-office terms', 'Top results are two years stale', 'Low-authority pages rank 3–7: room to enter'],
    maker: { role: 'builder', name: 'Site Builder', steps: ['Building a static comparison page', 'Writing five honest desk reviews'] },
    keywords: ['affiliate', 'content', 'site', 'seo', 'blog', 'digital'],
  },
  {
    key: 'review-bot',
    name: 'Review-request bot for Shopify stores',
    category: 'software',
    hypothesis: 'Small stores pay $9/month for a bot that asks buyers for reviews at the right moment; three customers cover the costs.',
    source: 'App store reviews and merchant forums',
    connector: 'github',
    stakeCents: 8_000,
    expectedReturnCents: 9_000,
    maxLossCents: 3_000,
    probabilityOfSuccess: 0.42,
    stop: 'build and hosting capped at $30 before the first paying store',
    evidence: {
      variant: 'dashboard',
      host: 'apps.example/review-request',
      title: 'Review apps: merchant complaints by month',
      figure: '$9/mo',
      lines: ['Target price', 'Competitor apps', 'Complaints on pricing'],
    },
    scouting: ['Reading merchant forum threads on review apps', 'Top apps start at $29/month', '"Too expensive for a small store" in 41 reviews'],
    maker: { role: 'builder', name: 'App Builder', steps: ['Scaffolding the bot and its webhook', 'Writing the onboarding page'] },
    keywords: ['saas', 'micro', 'software', 'app', 'bot', 'shopify', 'build'],
  },
  {
    key: 'invoice-api',
    name: 'Invoice-parsing API',
    category: 'software',
    hypothesis: 'An API that turns invoice PDFs into JSON sells per call to bookkeeping tools on an API marketplace.',
    source: 'API marketplace, finance category',
    connector: 'github',
    stakeCents: 4_500,
    expectedReturnCents: 6_000,
    maxLossCents: 3_000,
    probabilityOfSuccess: 0.4,
    stop: 'hosting capped at $30 a month until usage pays it',
    evidence: {
      variant: 'page',
      host: 'apis.example/category/finance',
      title: 'Invoice extraction APIs',
      figure: '$0.02/call',
      lines: ['3 listed, newest from 2023', 'Reviews mention poor line-item accuracy', 'Bookkeeping tools are the main buyers'],
    },
    scouting: ['Browsing finance APIs on the marketplace', 'Three invoice parsers, all weak on line items', 'Pricing benchmark: $0.02 a call'],
    maker: { role: 'builder', name: 'API Builder', steps: ['Prototyping the parser on 20 sample invoices', 'Writing the API docs'] },
    keywords: ['saas', 'api', 'software', 'build', 'micro'],
  },
  {
    key: 'seo-audits',
    name: 'Local SEO audits for dental clinics',
    category: 'services',
    hypothesis: 'Clinics with incomplete listings pay $90–150 for a one-page audit with fixes; an agent prepares them in bulk.',
    source: 'Maps listings in three mid-size cities',
    connector: 'web',
    stakeCents: 2_000,
    expectedReturnCents: 4_500,
    maxLossCents: 2_000,
    probabilityOfSuccess: 0.45,
    stop: 'data tools only, no outreach without your approval',
    evidence: {
      variant: 'page',
      host: 'maps.example/search?q=dentist',
      title: 'Dental clinics with incomplete listings',
      figure: '38 of 120',
      lines: ['No hours or photos on 38 listings', 'Average rating 4.6, so demand is real', 'Audit price benchmark $90–150'],
    },
    scouting: ['Sampling 120 clinic listings', '38 lack hours, photos, or categories', 'Competitor audits sell for $90–150'],
    keywords: ['seo', 'service', 'audit', 'local', 'freelance', 'research'],
  },
  {
    key: 'domain-flip',
    name: 'Expired-domain flips',
    category: 'commerce',
    hypothesis: 'Brandable expired domains in the AI niche resell for 5–10x registration within a quarter.',
    source: 'Expired-domain auctions',
    connector: 'web',
    stakeCents: 2_400,
    expectedReturnCents: 5_000,
    maxLossCents: 2_400,
    probabilityOfSuccess: 0.33,
    stop: 'registration fees only',
    evidence: {
      variant: 'listing',
      host: 'domains.example/expired?tld=ai',
      title: 'Expiring brandable domains',
      figure: '$12',
      lines: ['Sell-through under 10% a quarter', 'Median resale $90', 'Renewal fees add up'],
    },
    scouting: ['Scanning expired-domain auctions', 'Median resale $90 but sell-through under 10%', 'Holding costs eat most of the edge'],
    keywords: ['domain', 'flip', 'arbitrage', 'commerce'],
  },
  {
    key: 'momentum-basket',
    name: 'Index momentum basket',
    category: 'markets',
    hypothesis: 'A rules-based tilt toward the strongest sector ETFs captures part of the momentum premium with a trailing stop.',
    source: 'Market data, sector ETFs',
    connector: 'brokerage',
    stakeCents: 12_000,
    expectedReturnCents: 1_900,
    maxLossCents: 1_800,
    probabilityOfSuccess: 0.6,
    stop: 'trailing stop 15% below entry',
    evidence: {
      variant: 'dashboard',
      host: 'marketdata.example/sectors',
      title: 'Sector ETFs, 3-month relative strength',
      figure: '+6.1%',
      lines: ['Leader 3-mo return', 'Sectors above trend', 'Avg. daily spread (bp)'],
    },
    scouting: ['Ranking sector ETFs by 3-month strength', 'Top 3 sectors lead the index by 6.1%', 'Spreads are tight: under 2 basis points'],
    keywords: ['market', 'index', 'etf', 'stocks', 'trading', 'invest', 'momentum'],
  },
];

/**
 * Finds a board entry by its strategy name.
 *
 * @returns The entry, or `undefined` for a strategy the board did not suggest.
 */
export function opportunityByName(name: string): Opportunity | undefined {
  const n = name.toLowerCase();
  return OPPORTUNITIES.find((o) => o.name.toLowerCase() === n);
}

/**
 * Scores how well an entry matches free text, for a focused search.
 *
 * @returns The number of the entry's keywords and category words the text mentions.
 */
export function matchScore(o: Opportunity, text: string): number {
  const q = text.toLowerCase();
  let score = 0;
  for (const k of [...o.keywords, String(o.category).replace('_', ' ')]) if (q.includes(k)) score += 1;
  return score;
}
