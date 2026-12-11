import { describe, expect, it } from "vitest";

import { classifyAttendance, classifyAttendanceDetailed } from "./attendance.ts";

describe("attendance trust classification (F-181/c3)", () => {
  it("F-181/c3: returns unknown when no participant list is available", () => {
    expect(classifyAttendance([], ["acme.example"])).toBe("unknown");
    expect(classifyAttendance(null, ["acme.example"])).toBe("unknown");
    expect(classifyAttendance(undefined, ["acme.example"])).toBe("unknown");
  });

  it("F-181/c3: returns internal_only when every participant is an internal signedinUser", () => {
    const result = classifyAttendanceDetailed(
      [
        {
          name: "conferenceRecords/c1/participants/p1",
          signedinUser: { user: "users/1", displayName: "Ana Silva" },
          email: "ana@acme.example",
        },
        {
          name: "conferenceRecords/c1/participants/p2",
          signedinUser: { user: "users/2", displayName: "Ben Chen" },
          email: "ben@sub.acme.example",
        },
      ],
      ["@Acme.Example", "sub.acme.example"],
    );

    expect(result.trust).toBe("internal_only");
    expect(result.outsideCount).toBe(0);
    expect(result.reasons).toEqual([]);
    expect(result.participants).toEqual([
      { kind: "signedinUser", displayName: "Ana Silva", email: "ana@acme.example", external: false },
      { kind: "signedinUser", displayName: "Ben Chen", email: "ben@sub.acme.example", external: false },
    ]);
  });

  it("F-181/c3: flags outside_attendees for anonymousUser, phoneUser, or external-domain attendees", () => {
    expect(
      classifyAttendance(
        [
          { signedinUser: { user: "users/1", displayName: "Ana Silva" } },
          { anonymousUser: { displayName: "External Guest" } },
        ],
        ["acme.example"],
      ),
    ).toBe("outside_attendees");

    expect(
      classifyAttendance(
        [
          { signedinUser: { user: "users/1", displayName: "Ana Silva" } },
          { phoneUser: { displayName: "+1 415-555-0199" } },
        ],
        ["acme.example"],
      ),
    ).toBe("outside_attendees");

    const externalDomain = classifyAttendanceDetailed(
      [
        { kind: "signedinUser", displayName: "Ana Silva", email: "ana@acme.example" },
        { kind: "signedinUser", displayName: "Vendor Rep", email: "rep@vendor.example" },
        { kind: "phoneUser", displayName: "+1 415-555-0100" },
      ],
      ["acme.example"],
    );

    expect(externalDomain.trust).toBe("outside_attendees");
    expect(externalDomain.outsideCount).toBe(2);
    expect(externalDomain.reasons).toEqual(["external_domain", "phone_user"]);
    expect(externalDomain.participants.map((p) => p.external)).toEqual([false, true, true]);
  });
});
