import {
  commandGetNotRegisterdDetailElementIds,
  commandCreateElementDetails,
  commandRenewCollectionElementReplacement,
} from "@/lib/command";
import { scrapeSql } from "@/lib/scrapeSql";
import { reportError } from "@/lib/errors";

let registerDetailsInFlight: Promise<boolean> | null = null;
export const REPLACEMENT_DETAIL_HEARTBEAT_INTERVAL_MS = 30_000;

type ReplacementDetailOwner = {
  operationId: string;
  targetId: number;
};

const registerCollectionElementDetailsOnce = async (
  replacementOwner?: ReplacementDetailOwner,
) => {
  const missingIds = await commandGetNotRegisterdDetailElementIds();
  const ids = replacementOwner
    ? missingIds.filter((id) => id === replacementOwner.targetId)
    : missingIds;
  if (!ids.length) {
    return false;
  }

  const query = `select gamelist.id, gamelist.furigana, gamelist.sellday, gamelist.okazu, brandlist.brandname, brandlist.brandfurigana from gamelist inner join brandlist on brandlist.id = gamelist.brandname where gamelist.id IN (${ids.join(
    ", "
  )});`;
  const rows = await scrapeSql(query, 6);
  const details = rows.map(mapRowToElementDetail);
  if (replacementOwner) {
    await commandCreateElementDetails(details, replacementOwner.operationId);
  } else {
    await commandCreateElementDetails(details);
  }
  return details.length > 0;
};

export const registerCollectionElementDetails = async (
  replacementOwner?: ReplacementDetailOwner,
) => {
  if (replacementOwner) {
    // The replacement already owns its target mutation lease. It must not inherit a normal
    // global run that may be waiting for that same target lock.
    let heartbeatError: unknown;
    let heartbeatInFlight = false;
    const heartbeat = async () => {
      if (heartbeatInFlight || heartbeatError) return;
      heartbeatInFlight = true;
      try {
        await commandRenewCollectionElementReplacement(
          replacementOwner.operationId,
          replacementOwner.targetId,
        );
      } catch (error) {
        heartbeatError = error;
      } finally {
        heartbeatInFlight = false;
      }
    };
    const heartbeatTimer = setInterval(() => {
      void heartbeat();
    }, REPLACEMENT_DETAIL_HEARTBEAT_INTERVAL_MS);
    try {
      await registerCollectionElementDetailsOnce(replacementOwner);
      if (heartbeatError) throw heartbeatError;
    } finally {
      clearInterval(heartbeatTimer);
    }
    return;
  }
  if (registerDetailsInFlight) {
    return registerDetailsInFlight;
  }

  registerDetailsInFlight = registerCollectionElementDetailsOnce().finally(() => {
    registerDetailsInFlight = null;
  });
  return registerDetailsInFlight;
};

export const registerCollectionElementDetailsForStartup = async () => {
  try {
    return await registerCollectionElementDetails();
  } catch (error) {
    reportError("startup.collectionElementDetails", error);
  }
};

export const __resetRegisterCollectionElementDetailsForTest = () => {
  registerDetailsInFlight = null;
};

export const mapRowToElementDetail = (row: string[]) => ({
  collectionElementId: +row[0],
  gamenameRuby: row[1],
  sellday: row[2],
  isNukige: row[3].includes("t"),
  brandname: row[4],
  brandnameRuby: row[5],
});
