import { describe, expect, it } from "vitest";
import { fixJosa } from "./josa";

describe("fixJosa", () => {
  it("reads Hangul final consonants", () => {
    expect(fixJosa("서버을(를) 시작해요")).toBe("서버를 시작해요");
    expect(fixJosa("플러그인을(를) 지웠어요")).toBe("플러그인을 지웠어요");
    expect(fixJosa("월드이(가) 없어요")).toBe("월드가 없어요");
    expect(fixJosa("폴더(으)로 옮겨요")).toBe("폴더로 옮겨요");
    expect(fixJosa("파일(으)로 옮겨요")).toBe("파일로 옮겨요");
    expect(fixJosa("백업(으)로 돌아가요")).toBe("백업으로 돌아가요");
  });
  it("reads Latin words and digits", () => {
    expect(fixJosa("Paper을(를) 받아요")).toBe("Paper를 받아요");
    expect(fixJosa("Monolab 이(가) 필요해요")).toBe("Monolab이 필요해요");
    expect(fixJosa("Pumpkin은(는) 달라요")).toBe("Pumpkin은 달라요");
    expect(fixJosa("25565을(를) 열어요")).toBe("25565를 열어요");
    expect(fixJosa("1.21.1(으)로 바꿔요")).toBe("1.21.1로 바꿔요");
  });
  it("looks past quotes and brackets", () => {
    expect(fixJosa("'world'을(를) 지울까요?")).toBe("'world'를 지울까요?");
  });
  it("leaves particles it can't read", () => {
    expect(fixJosa("…을(를)")).toBe("…을(를)");
    expect(fixJosa("괄호(설명)는 그대로")).toBe("괄호(설명)는 그대로");
  });
});
