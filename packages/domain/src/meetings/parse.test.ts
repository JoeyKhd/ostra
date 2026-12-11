import {
  GOOGLE_SCOPE_DOCS_READONLY,
  GOOGLE_SCOPE_MEET_READONLY,
  createGeminiMeetingNotesDocFixture,
  createMeetConferenceFixture,
  startFakeGoogleDocsServer,
} from "@ostra/adapter-sdk/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { formatTranscriptEntries, parseDecisionLine, parseGeminiMeetingDoc } from "./parse.ts";

describe("Gemini Docs & Meet transcript parser (F-181)", () => {
  it("F-181/c1: extracts Quick notes, Full notes, recursive childTabs, Decisions statuses, @Person emails and RichLinks from a two-tab Gemini Doc", async () => {
    const docFixture = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-sprint-42",
      title: "Sprint Planning - Notes by Gemini",
      revisionId: "rev-42",
      ticketKey: "ENG-42",
      transcriptDocId: "gdoc-transcript-42",
      includeChildTab: true,
    });
    const fake = await startFakeGoogleDocsServer({
      documents: [docFixture],
      injectUnknownVendorFields: true,
    });
    try {
      const { accessToken } = fake.issueTestToken({ scopes: [GOOGLE_SCOPE_DOCS_READONLY] });
      const res = await fetch(`${fake.origin}/v1/documents/gdoc-sprint-42?includeTabsContent=true`, {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(res.status).toBe(200);
      const rawDoc: unknown = await res.json();

      const parsed = parseGeminiMeetingDoc(rawDoc);

      expect(parsed.documentId).toBe("gdoc-sprint-42");
      expect(parsed.title).toBe("Sprint Planning - Notes by Gemini");
      expect(parsed.revisionId).toBe("rev-42");
      expect(parsed.tabs.map((tab) => tab.title)).toEqual(["Quick notes", "Full notes"]);
      expect(parsed.tabs[1]?.childTabs.map((tab) => tab.title)).toEqual(["Attachments"]);

      expect(parsed.quickNotesMarkdown).toContain("ENG-42");
      expect(parsed.quickNotesMarkdown).toContain("@Ana Silva <ana@acme.example>");
      expect(parsed.fullNotesMarkdown).toContain("Detailed architecture review covering ENG-42");
      expect(parsed.fullNotesMarkdown).toContain("Companion transcript:");

      expect(parsed.summary).toContain("Detailed architecture review covering ENG-42");

      expect(parsed.decisions).toEqual([
        {
          status: "aligned",
          text: "Keep Google OAuth tokens exclusively in core's secret store and never inject them into runner boxes.",
        },
        {
          status: "needs_further_discussion",
          text: "Confirm whether optional Calendar event attachments should sync on v1.1.",
        },
        {
          status: "disagreed",
          text: "Rejected blind ingestion of a member's entire Google Meet root folder.",
        },
        {
          status: "shelved",
          text: "Postponed Workspace Events Cloud Pub/Sub subscriptions until an install asks for sub-minute push.",
        },
      ]);

      expect(parsed.actionItems).toEqual([
        {
          text: "Ana Silva to add exponential backoff retries on ENG-42 when smartNotes state is ENDED.",
          assigneeName: "Ana Silva",
          assigneeEmail: "ana@acme.example",
        },
        {
          text: "Ben Chen to add Drive shortcut target resolution and handle 403/404 per Doc.",
          assigneeName: "Ben Chen",
          assigneeEmail: "ben@acme.example",
        },
      ]);

      expect(parsed.details).toContain("Full speaker-attributed utterances");
      expect(parsed.richLinks).toEqual([
        {
          title: "Sprint Planning - Transcript",
          uri: "https://docs.google.com/document/d/gdoc-transcript-42/edit",
          mimeType: "application/vnd.google-apps.document",
          tabTitle: "Full notes",
        },
      ]);
    } finally {
      await fake.close();
    }
  });

  it("F-181/c6: gracefully preserves full Markdown when tabs or headings are renamed or in another language and tolerates unknown vendor fields", () => {
    const rawSpanishDoc = {
      documentId: "gdoc-es-1",
      title: "Reunion semanal de producto",
      revisionId: "rev-es-1",
      xGoogleFutureField: { cohort: "2026-canary" },
      tabs: [
        {
          tabProperties: { tabId: "t.resumen", title: "Resumen rapido" },
          documentTab: {
            body: {
              content: [
                {
                  paragraph: {
                    paragraphStyle: { namedStyleType: "HEADING_2" },
                    elements: [{ textRun: { content: "Puntos clave\n" } }],
                  },
                },
                {
                  paragraph: {
                    elements: [{ textRun: { content: "Revisamos la integracion con ENG-99 y el cronograma.\n" } }],
                  },
                },
              ],
            },
          },
        },
        {
          tabProperties: { tabId: "t.notas", title: "Notas completas" },
          documentTab: {
            body: {
              content: [
                {
                  paragraph: {
                    paragraphStyle: { namedStyleType: "HEADING_2" },
                    elements: [{ textRun: { content: "Acuerdos\n" } }],
                  },
                },
                {
                  paragraph: {
                    bullet: { listId: "l1", nestingLevel: 0 },
                    elements: [
                      {
                        person: {
                          personId: "kix.p1",
                          personProperties: { name: "Sofia Ruiz", email: "SOFIA@ACME.EXAMPLE" },
                        },
                      },
                      { textRun: { content: " prepara el rollout.\n" } },
                    ],
                  },
                },
                {
                  paragraph: {
                    elements: [
                      {
                        textRun: {
                          content: "Texto sugerido que no fue aceptado.\n",
                          suggestedInsertionIds: ["sug-1"],
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      ],
    };

    const parsed = parseGeminiMeetingDoc(rawSpanishDoc);
    expect(parsed.quickNotesMarkdown).toContain("Puntos clave");
    expect(parsed.quickNotesMarkdown).toContain("ENG-99");
    expect(parsed.fullNotesMarkdown).toContain("Acuerdos");
    expect(parsed.fullNotesMarkdown).toContain("@Sofia Ruiz <sofia@acme.example>");
    // Suggested insertions are excluded by default (`PREVIEW_WITHOUT_SUGGESTIONS`).
    expect(parsed.fullNotesMarkdown).not.toContain("Texto sugerido");
    expect(parsed.searchableText).toContain("Reunion semanal de producto");
    expect(parsed.searchableText).toContain("ENG-99");

    // Suffix & plain-prefix decision status formats also parse cleanly.
    expect(parseDecisionLine("Adopt zero-Pub/Sub polling (Aligned)")).toEqual({
      status: "aligned",
      text: "Adopt zero-Pub/Sub polling",
    });
    expect(parseDecisionLine("Shelved: live voice bots")).toEqual({
      status: "shelved",
      text: "live voice bots",
    });
    expect(parseDecisionLine("Keep notes separate from memory")).toEqual({
      status: "unknown",
      text: "Keep notes separate from memory",
    });
  });

  it("F-181/c2: formats Meet REST v2 TranscriptEntry[] + participants into speaker-attributed timestamped Markdown for transcript fallback", async () => {
    const conference = createMeetConferenceFixture({
      id: "conf-fallback-1",
      includeSmartNote: false,
      entries: [
        {
          id: "e-2",
          participant: "p-ben",
          text: "I will verify Drive shortcuts on Shared Drives.",
          startTime: "2026-12-10T10:04:00.000Z",
        },
        {
          id: "e-1",
          participant: "p-ana",
          text: "Let us ship ENG-42 polling backoff first.",
          startTime: "2026-12-10T10:03:00.000Z",
        },
        {
          id: "e-3",
          participant: "p-unknown",
          text: "Follow up on retry headers.",
          startTime: "2026-12-10T10:05:10.000Z",
        },
      ],
    });
    const fake = await startFakeGoogleDocsServer({
      conferenceRecords: [conference],
      injectUnknownVendorFields: true,
    });
    try {
      const { accessToken } = fake.issueTestToken({ scopes: [GOOGLE_SCOPE_MEET_READONLY] });
      const [entriesRes, participantsRes] = await Promise.all([
        fetch(`${fake.origin}/v2/conferenceRecords/conf-fallback-1/transcripts/tr-1/entries`, {
          headers: { authorization: `Bearer ${accessToken}` },
        }),
        fetch(`${fake.origin}/v2/conferenceRecords/conf-fallback-1/participants`, {
          headers: { authorization: `Bearer ${accessToken}` },
        }),
      ]);
      expect(entriesRes.status).toBe(200);
      expect(participantsRes.status).toBe(200);
      const entriesBody = z.looseObject({ transcriptEntries: z.array(z.unknown()).optional() }).parse(await entriesRes.json());
      const participantsBody = z.looseObject({ participants: z.array(z.unknown()).optional() }).parse(await participantsRes.json());

      const formatted = formatTranscriptEntries(
        entriesBody.transcriptEntries ?? [],
        participantsBody.participants ?? [],
      );

      expect(formatted.entryCount).toBe(3);
      expect(formatted.speakers).toEqual(["Ana Silva", "Ben Chen", "Unknown speaker"]);
      expect(formatted.markdown).toBe(
        [
          "- [10:03:00 UTC] **Ana Silva:** Let us ship ENG-42 polling backoff first.",
          "- [10:04:00 UTC] **Ben Chen:** I will verify Drive shortcuts on Shared Drives.",
          "- [10:05:10 UTC] **Unknown speaker:** Follow up on retry headers.",
        ].join("\n"),
      );
    } finally {
      await fake.close();
    }
  });
});
