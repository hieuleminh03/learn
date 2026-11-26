import type { APIRoute } from 'astro';
import { getBookmarksList, getContinueItems, getQueueRows } from '../../lib/aggregate';
import { json } from '../../lib/api';
import { countDueCards } from '../../lib/cards';
import { duePractice } from '../../lib/practice';

export const GET: APIRoute = () => {
  const dueCards = countDueCards();
  const dueProblems = duePractice().length;
  return json({
    recent: getContinueItems(5),
    bookmarks: getBookmarksList(5),
    queue: getQueueRows().slice(0, 5),
    dueCount: dueCards + dueProblems,
    dueCardsCount: dueCards,
    dueProblemsCount: dueProblems,
  });
};
