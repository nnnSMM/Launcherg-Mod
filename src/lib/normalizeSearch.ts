// 読みの長音と英字を保ち、表示名・批評空間の読み・入力を同じ表記で比べる。
export const normalizeSearch = (text?: string | null) =>
  (text ?? "").normalize("NFKC").toLowerCase().replace(/[ァ-ヶ]/g, (char) =>
    String.fromCharCode(char.charCodeAt(0) - 0x60),
  );
