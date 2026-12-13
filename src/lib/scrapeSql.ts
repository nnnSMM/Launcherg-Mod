import { convertSpecialCharacters } from "@/lib/utils";
import { withRequestTimeout } from "@/lib/requestTimeout";
import { fetch } from "@tauri-apps/plugin-http";

export const parseQueryResultHtml = (
  html: string,
  colNums: number,
  emptyHeaders?: readonly string[],
): string[][] => {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");

  const rows: string[][] = [];
  const result = doc.querySelectorAll("#query_result_main tr");
  result.forEach((tr, i) => {
    if (i === 0) {
      return;
    }
    const row: string[] = [];
    let isSkip = false;
    for (let index = 0; index < colNums; index++) {
      const scrapeIndex = index + 1;
      const col = tr.querySelector(`td:nth-child(${scrapeIndex})`);
      if (!col) {
        isSkip = true;
        break;
      }
      row.push(convertSpecialCharacters(col.innerHTML));
    }
    if (isSkip) {
      return;
    }
    rows.push(row);
  });
  // Only a valid header with no data rows is evidence of an empty delta.
  if (emptyHeaders && !rows.length) {
    const cells = result[0]?.children;
    if (result.length !== 1 || cells.length !== colNums ||
        emptyHeaders.some((name, i) => cells[i]?.textContent?.trim().toLowerCase() !== name)) {
      throw new Error("Missing or malformed game catalog result");
    }
  }
  return rows;
};

export const scrapeSql = async (query: string, colNums: number, emptyHeaders?: readonly string[]) => {
  try {
    const formData = new FormData();
    formData.append("sql", query);
    const html = await withRequestTimeout(async (signal) => {
      const response = await fetch(
        "https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/sql_for_erogamer_form.php",
        {
          method: "POST",
          body: formData,
          signal,
        },
      );
      if (emptyHeaders && !response.ok) throw new Error(`Game catalog HTTP ${response.status}`);
      return response.text();
    });
    return parseQueryResultHtml(html, colNums, emptyHeaders);
  } catch (e) {
    if (emptyHeaders) throw e;
    console.error(e);
    return [];
  }
};
