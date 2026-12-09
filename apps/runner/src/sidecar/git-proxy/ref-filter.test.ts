import { describe, expect, it } from "vitest";
import { encodePkt, FLUSH_PKT } from "./pkt-line.ts";
import { filterAdvertisement, filterLsRefs, isOtherTasksRef, readUploadPackRequest } from "./ref-filter.ts";

// The git proxy's ref filter (credentials F8 of the pre-launch security review), on the protocol's
// own bytes: what stock git sends through the proxy is `git-proxy.test.ts`'s.

const own = "refs/ostra/wip/task-1";
const other = "refs/ostra/wip/task-2";
const oid = (digit: string): string => digit.repeat(40);
// "flush" and "delim" are the special packets; any other string is a data line.
const pkts = (...lines: readonly string[]): Buffer =>
  Buffer.concat(lines.map((line) => (line === "flush" ? FLUSH_PKT : line === "delim" ? Buffer.from("0001") : encodePkt(line))));

describe("the git proxy's ref filter", () => {
  it("F-090/c1: hides every ref under refs/ostra/ but the task's own hidden ref, peeled entries included", () => {
    expect(isOtherTasksRef(other, own)).toBe(true);
    expect(isOtherTasksRef(`${other}^{}`, own)).toBe(true);
    expect(isOtherTasksRef("refs/ostra/anything", own)).toBe(true);
    expect(isOtherTasksRef(own, own)).toBe(false);
    expect(isOtherTasksRef("refs/heads/main", own)).toBe(false);
    expect(isOtherTasksRef("refs/ostra-not/x", own)).toBe(false);
  });

  it("F-090/c1: drops other tasks' refs from a v0 advertisement, moving the capabilities on when the first line goes", () => {
    const advert = pkts("# service=git-upload-pack\n", "flush", `${oid("a")} ${other}\0multi_ack side-band-64k\n`, `${oid("b")} refs/heads/main\n`, `${oid("c")} ${own}\n`, "flush");
    expect(filterAdvertisement(advert, own)).toEqual(
      pkts("# service=git-upload-pack\n", "flush", `${oid("b")} refs/heads/main\0multi_ack side-band-64k\n`, `${oid("c")} ${own}\n`, "flush"),
    );
    // Nothing left: git's own empty-repo line carries the capabilities.
    const only = pkts("# service=git-receive-pack\n", "flush", `${oid("a")} ${other}\0report-status\n`, "flush");
    expect(filterAdvertisement(only, own)).toEqual(pkts("# service=git-receive-pack\n", "flush", `${oid("0")} capabilities^{}\0report-status\n`, "flush"));
    // A v2 capability advertisement holds no refs: as it came.
    const v2 = pkts("# service=git-upload-pack\n", "flush", "version 2\n", "ls-refs=unborn\n", "fetch=shallow\n", "flush");
    expect(filterAdvertisement(v2, own)).toEqual(v2);
    expect(filterAdvertisement(Buffer.from("not pkt-lines"), own)).toBeNull();
  });

  it("F-090/c1: drops other tasks' refs from a v2 ls-refs answer, and reads a v2 fetch's want-refs", () => {
    const answer = pkts(`${oid("b")} refs/heads/main symref-target:x\n`, `${oid("a")} ${other}\n`, `${oid("c")} ${own}\n`, "flush");
    expect(filterLsRefs(answer, own)).toEqual(pkts(`${oid("b")} refs/heads/main symref-target:x\n`, `${oid("c")} ${own}\n`, "flush"));
    expect(readUploadPackRequest(pkts("command=fetch\n", "agent=git/2\n", "delim", `want-ref ${other}\n`, `want ${oid("d")}\n`, "done\n", "flush"))).toEqual({ command: "fetch", wantRefs: [other] });
    expect(readUploadPackRequest(pkts(`want ${oid("d")} multi_ack\n`, "flush", "done\n"))).toEqual({ command: null, wantRefs: [] });
  });
});
