import { taskEvent } from '../agent/tasks.ts';
import { answerQuestion, extract, readPage, readSite, searchWeb } from '../agent/web.ts';
import { findLookups, LOOKUPS, LOOKUP_TOPICS, lookupsConfigured, runLookup } from '../agent/lookups.ts';
import { siteName, type Ability } from './types.ts';

/** Reading the web and live data. Nothing here changes anything. */
export const research: Ability[] = [
  {
    tool: { name: 'answer', description: 'Get a researched answer to one factual question, with sources. The quickest choice for a simple question.', parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] } },
    async run(a, j) { taskEvent(j.task.id, 'tool', `Looking into: ${a.question}`); return { data: await answerQuestion(String(a.question)) }; },
  },
  {
    tool: { name: 'search_web', description: 'Search the live web or recent news. Returns titles, urls and snippets.', parameters: { type: 'object', properties: { query: { type: 'string' }, news: { type: 'boolean', description: 'true to search news articles' } }, required: ['query'] } },
    async run(a, j) { taskEvent(j.task.id, 'tool', `Searching ${a.news ? 'the news' : 'the web'}: ${a.query}`); return { data: await searchWeb(String(a.query), a.news === true ? 'news' : 'web') }; },
  },
  {
    tool: { name: 'read_site', description: 'Find and read the pages of one website that match a topic, e.g. the careers or refund pages of a company.', parameters: { type: 'object', properties: { site: { type: 'string', description: 'e.g. acme.com' }, topic: { type: 'string' } }, required: ['site', 'topic'] } },
    async run(a, j) { taskEvent(j.task.id, 'tool', `Reading ${siteName(a.site)} about ${a.topic}`); return { data: await readSite(String(a.site), String(a.topic)) }; },
  },
  {
    tool: { name: 'read_page', description: 'Read a web page as markdown.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
    async run(a, j) { taskEvent(j.task.id, 'tool', `Reading ${siteName(a.url)}`); return { data: await readPage(a.url) }; },
  },
  {
    tool: { name: 'extract', description: 'Extract structured fields from a page. Give a JSON Schema of the fields you need.', parameters: { type: 'object', properties: { url: { type: 'string' }, schema: { type: 'object' } }, required: ['url', 'schema'] } },
    async run(a, j) { taskEvent(j.task.id, 'tool', `Reading ${siteName(a.url)}`); return { data: await extract(a.url, a.schema) }; },
  },
  {
    available: lookupsConfigured,
    tool: { name: 'find_lookups', description: `Live data lookups for a topic: ${LOOKUP_TOPICS.join(', ')}. Returns each lookup and the input it takes. Prefer these to web search for job listings, flights, hotels, businesses, prices and quotes.`, parameters: { type: 'object', properties: { topic: { type: 'string', enum: LOOKUP_TOPICS } }, required: ['topic'] } },
    async run(a) { return { data: await findLookups(String(a.topic)) }; },
  },
  {
    available: lookupsConfigured,
    tool: { name: 'run_lookup', description: 'Run one lookup from find_lookups. Read-only. Never put the user\'s name, contact details or documents in the input.', parameters: { type: 'object', properties: { lookup: { type: 'string', description: 'Exact lookup name from find_lookups.' }, input: { type: 'object' } }, required: ['lookup', 'input'] } },
    async run(a, j) {
      taskEvent(j.task.id, 'tool', `Looking up: ${LOOKUPS[a.lookup]?.use ?? 'live data'}`);
      return { data: await runLookup({ userId: j.user.id, taskId: j.task.id, lookup: String(a.lookup), input: a.input && typeof a.input === 'object' ? a.input : {} }) };
    },
  },
];
