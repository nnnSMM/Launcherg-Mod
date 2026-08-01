import { convertSpecialCharacters } from "@/lib/utils";
import { withRequestTimeout } from "@/lib/requestTimeout";
import { fetch } from "@tauri-apps/plugin-http";

export const parseQueryResultHtml = (
  html: string,
  colNums: number
): string[][] => {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");

  const rows: string[][] = [];
  doc.querySelectorAll("#query_result_main tr").forEach((tr, i) => {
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
  return rows;
};

export const scrapeSql = async (query: string, colNums: number) => {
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
      return response.text();
    });
    return parseQueryResultHtml(html, colNums);
  } catch (e) {
    console.error(e);
    return [];
  }
};
