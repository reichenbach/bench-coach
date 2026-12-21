/**
 * The tolerant reader, tested against the files coaches actually have rather
 * than the file we wish they had.
 */

import { describe, expect, it } from "vitest";

import { normalizePositions, parseCsv, parseRoster, parseSchedule, toIsoDate } from "../src/parse";

describe("parseCsv", () => {
  it("survives a byte order mark, CRLF and a trailing blank line", () => {
    const rows = parseCsv("﻿a,b\r\n1,2\r\n\r\n");
    expect(rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("keeps a comma inside a quoted field", () => {
    expect(parseCsv('player,notes\nCedar,"freshman, limited reps"')[1]).toEqual([
      "Cedar",
      "freshman, limited reps",
    ]);
  });

  it("reads a doubled quote as one quote", () => {
    expect(parseCsv('a\n"he said ""go"""')[1]).toEqual(['he said "go"']);
  });
});

describe("roster headers", () => {
  it("takes the header a spreadsheet actually writes", () => {
    const out = parseRoster('Player Name,Positions Played,B,T\nCedar,SS/2B,S,R');
    expect(out.problem).toBeNull();
    expect(out.rows[0]).toEqual({
      player: "Cedar",
      positions: "SS/2B",
      bats: "S",
      throws: "R",
      notes: null,
    });
  });

  it("takes NAME and POS in shouting caps", () => {
    const out = parseRoster("NAME,POS\nCedar,ss");
    expect(out.rows[0].player).toBe("Cedar");
    expect(out.rows[0].positions).toBe("SS");
  });

  it("joins a first name column and a last name column", () => {
    const out = parseRoster("First,Last,Pos\nAlex,Cedar,SS");
    expect(out.rows[0].player).toBe("Alex Cedar");
    expect(out.rows[0].positions).toBe("SS");
  });

  it("says what is missing rather than saving an empty roster", () => {
    const out = parseRoster("uniform,height\n12,six foot");
    expect(out.rows).toHaveLength(0);
    expect(out.problem).toContain("No player column found");
    // It names the columns the file actually had, so a coach can see the
    // mismatch without opening the file again.
    expect(out.problem).toContain("uniform, height");
  });

  it("skips a blank name and the same player twice", () => {
    const out = parseRoster("player,pos\nCedar,SS\n,2B\nCedar,3B");
    expect(out.rows).toHaveLength(1);
    expect(out.skipped).toBe(2);
  });

  it("normalizes however the positions were separated", () => {
    expect(normalizePositions("ss, 2b / 3B")).toBe("SS/2B/3B");
    expect(normalizePositions("")).toBeNull();
  });
});

describe("schedule dates", () => {
  it("reads every shape a spreadsheet writes", () => {
    expect(toIsoDate("2027-03-14")).toBe("2027-03-14");
    expect(toIsoDate("3/14/2027")).toBe("2027-03-14");
    expect(toIsoDate("3/14/27")).toBe("2027-03-14");
    expect(toIsoDate("03-14-2027")).toBe("2027-03-14");
    expect(toIsoDate("Mar 14, 2027")).toBe("2027-03-14");
    expect(toIsoDate("March 14 2027")).toBe("2027-03-14");
    expect(toIsoDate("14 March 2027")).toBe("2027-03-14");
  });

  it("uses the year it was given when the date does not carry one", () => {
    expect(toIsoDate("3/14", 2027)).toBe("2027-03-14");
    expect(toIsoDate("Mar 14", 2027)).toBe("2027-03-14");
  });

  it("says no rather than guessing at something unreadable", () => {
    expect(toIsoDate("next friday")).toBeNull();
    expect(toIsoDate("")).toBeNull();
    expect(toIsoDate("13/45/2027")).toBeNull();
  });

  it("stores ISO so the schedule sorts, whatever was typed", () => {
    const out = parseSchedule(
      "Game Date,Opp,H/A\n3/14/2027,Opponent B,A\nMar 1 2027,Opponent A,H\n",
    );
    expect(out.rows.map((r) => r.date)).toEqual(["2027-03-01", "2027-03-14"]);
    expect(out.rows[0].site).toBe("home");
    expect(out.rows[1].site).toBe("away");
  });

  it("skips a row it cannot read rather than dropping the whole file", () => {
    const out = parseSchedule("date,opponent\n3/14/2027,Opponent A\nwhenever,Opponent B\n");
    expect(out.rows).toHaveLength(1);
    expect(out.skipped).toBe(1);
  });

  it("says what is missing when the header has no opponent", () => {
    const out = parseSchedule("date,where\n3/14/2027,here");
    expect(out.problem).toContain("No date column or no opponent column found");
  });
});
