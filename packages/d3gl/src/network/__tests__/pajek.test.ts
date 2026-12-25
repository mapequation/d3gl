import { describe, it, expect } from "vitest";
import { parsePajek, parseNetwork, detectFormat } from "../pajek.js";

describe("parsePajek", () => {
  it("reads *Vertices labels + coordinates and *Arcs as a directed, 0-based edge list", () => {
    const p = parsePajek(
      ['*Vertices 3', '1 "Alpha" 0.1 0.2', '2 "Beta" 0.5 0.5', '3 "Gamma" 0.9 0.1', "*Arcs", "1 2 2.0", "2 3"].join(
        "\n",
      ),
    );

    expect(p.nodeCount).toBe(3);
    expect(p.labels).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(p.directed).toBe(true);
    expect(Array.from(p.source)).toEqual([0, 1]); // ids are 1-based in Pajek, dense 0-based here
    expect(Array.from(p.target)).toEqual([1, 2]);
    expect(Array.from(p.weight)).toEqual([2.0, 1]); // missing 3rd column defaults to 1
    expect(p.positions).toBeInstanceOf(Float32Array);
    expect(Array.from(p.positions!)).toEqual([
      0.1, 0.2, 0.5, 0.5, 0.9, 0.1,
    ].map((v) => Math.fround(v)));
  });

  it("reads *Edges as undirected (directed = false) and a third weight column", () => {
    const p = parsePajek(['*Vertices 2', '1 "a"', '2 "b"', "*Edges", "1 2 3.5"].join("\n"));

    expect(p.directed).toBe(false);
    expect(Array.from(p.source)).toEqual([0]);
    expect(Array.from(p.target)).toEqual([1]);
    expect(Array.from(p.weight)).toEqual([3.5]);
    expect(p.positions).toBeUndefined(); // no coordinates present
  });

  it("ignores % comments and blank lines and treats section headers case-insensitively", () => {
    const p = parsePajek(["% a comment", "*vertices 2", '1 "x"', "", '2 "y"', "% mid", "*ARCS", "1 2"].join("\n"));

    expect(p.nodeCount).toBe(2);
    expect(p.labels).toEqual(["x", "y"]);
    expect(p.directed).toBe(true);
    expect(Array.from(p.source)).toEqual([0]);
  });

  it("expands *Edgeslist adjacency rows into pairwise undirected edges", () => {
    const p = parsePajek(['*Vertices 3', '1 "a"', '2 "b"', '3 "c"', "*Edgeslist", "1 2 3"].join("\n"));

    expect(p.directed).toBe(false);
    expect(Array.from(p.source)).toEqual([0, 0]);
    expect(Array.from(p.target)).toEqual([1, 2]);
  });

  it("defaults a vertex with no label to its id and infers nodeCount when *Vertices is absent", () => {
    const p = parsePajek(["*Arcs", "1 3", "3 2"].join("\n"));

    expect(p.nodeCount).toBe(3); // the ids the links use
    expect(p.labels).toEqual(["1", "2", "3"]);
    expect(Array.from(p.ids!)).toEqual([1, 2, 3]);
    expect(Array.from(p.source)).toEqual([0, 2]);
    expect(Array.from(p.target)).toEqual([2, 1]);
  });

  // Infomap 2.15.1 outputs nodes 0, 2, 5 and 7 (7 unnamed) for this file (#590).
  it("keys vertices by id as Infomap does: 0, gaps and link-only ids", () => {
    const p = parsePajek(
      ["*Vertices 3", '0 "zero"', '2 "two"', '5 "five"', "*Edges", "0 2", "2 5 2", "5 7"].join("\n"),
    );

    expect(p.nodeCount).toBe(4);
    expect(Array.from(p.ids!)).toEqual([0, 2, 5, 7]);
    expect(p.labels).toEqual(["zero", "two", "five", "7"]);
    expect(Array.from(p.source)).toEqual([0, 1, 2]);
    expect(Array.from(p.target)).toEqual([1, 2, 3]);
    expect(Array.from(p.weight)).toEqual([1, 2, 1]);
  });

  it("adds no nodes for the *Vertices count", () => {
    const p = parsePajek(["*Vertices 5", '1 "a"', '2 "b"', '3 "c"', "*Edges", "1 2", "2 3"].join("\n"));

    expect(p.nodeCount).toBe(3);
    expect(Array.from(p.ids!)).toEqual([1, 2, 3]);
  });

  it("orders nodes by id whatever the order of the vertex lines, with their coordinates", () => {
    const p = parsePajek(['*Vertices 3', '30 "c" 0.3 0.3', '10 "a" 0.1 0.1', '20 "b"', "*Arcs", "30 10"].join("\n"));

    expect(Array.from(p.ids!)).toEqual([10, 20, 30]);
    expect(p.labels).toEqual(["a", "b", "c"]);
    expect(Array.from(p.source)).toEqual([2]);
    expect(Array.from(p.target)).toEqual([0]);
    expect(Array.from(p.positions!)).toEqual([0.1, 0.1, 0, 0, 0.3, 0.3].map((v) => Math.fround(v)));
  });

  it("reads # lines as comments in every section (#589)", () => {
    const p = parsePajek(["# header", "*Vertices 2", "# names", '1 "a"', '2 "b"', "*Edges", "# links", "1 2"].join("\n"));

    expect(p.nodeCount).toBe(2);
    expect(Array.from(p.source)).toEqual([0]);
    expect(Array.from(p.target)).toEqual([1]);
  });

  it("orders ids above the lookup table's cap after the others, up to 4294967295", () => {
    // A few lines cap the table at a few ids, so 5000000 and 4294967295 take the Map path.
    const p = parsePajek(
      [
        "*Vertices",
        '4294967295 "max"',
        '0 "zero"',
        '5000000 "big"',
        '3 "small"',
        "*Arcs",
        "4294967295 0",
        "5000000 3",
        "3 4294967295",
      ].join("\n"),
    );

    expect(Array.from(p.ids!)).toEqual([0, 3, 5000000, 4294967295]);
    expect(p.labels).toEqual(["zero", "small", "big", "max"]);
    expect(Array.from(p.source)).toEqual([3, 2, 1]);
    expect(Array.from(p.target)).toEqual([0, 1, 3]);
  });

  it("names and places vertices whose lines come after the links that use them", () => {
    const p = parsePajek(["*Edges", "3 1", "*Vertices", '3 "three" 5 5', '1 "one"'].join("\n"));

    expect(Array.from(p.ids!)).toEqual([1, 3]);
    expect(p.labels).toEqual(["one", "three"]);
    expect(Array.from(p.source)).toEqual([1]);
    expect(Array.from(p.target)).toEqual([0]);
    expect(Array.from(p.positions!)).toEqual([0, 0, 5, 5]);
  });

  it("reads CRLF line endings and a leading + on ids, as Infomap does", () => {
    const p = parsePajek('*Vertices 2\r\n+1 "a"\r\n2 "b"\r\n*Edges\r\n+1 2\r\n');

    expect(p.labels).toEqual(["a", "b"]);
    expect(Array.from(p.ids!)).toEqual([1, 2]);
    expect(Array.from(p.source)).toEqual([0]);
  });

  it("throws on a line without valid vertex ids, naming it, as Infomap refuses it", () => {
    expect(() => parsePajek("*Edges\n1 2\na b")).toThrow('line 3 ("a b")');
    expect(() => parsePajek("*Edges\n-1 2")).toThrow("line 2");
    expect(() => parsePajek("*Edges\n1")).toThrow("line 2");
    expect(() => parsePajek("*Edges\n4294967296 1")).toThrow("line 2");
    expect(() => parsePajek('*Vertices 1\n5000000000 "big"')).toThrow("line 2");
    expect(() => parsePajek('*Vertices 1\n"no id"')).toThrow("line 2");
    expect(() => parsePajek("*Vertices 1\n12abc")).toThrow("line 2");
    expect(() => parsePajek('*Vertices 1\n1"a"')).toThrow("line 2");
    expect(() => parsePajek("*Edgeslist\n1 2 x")).toThrow("line 2");
  });
});

describe("detectFormat / parseNetwork", () => {
  it("detects Pajek by a section heading in the text, whatever the filename, else edge list (#407)", () => {
    for (const heading of ["*Vertices 2", "*Arcs", "*Edges", "*Links", "*Arcslist", "*Edgeslist", "  *LINKS 1"]) {
      const text = `# comment\n\n${heading}\n1 2`;
      expect(detectFormat(text), heading).toBe("pajek");
      expect(detectFormat(text, "graph.txt"), heading).toBe("pajek");
      expect(detectFormat(text, "graph.net"), heading).toBe("pajek");
    }
    // No heading: plain links, a commented-out heading, and labels that only resemble one.
    for (const text of ["a b 2\nb c 1", "# *Edges\n1 2", "a *Edges\nb c", "*linkshub a\n*edges_x b"]) {
      expect(detectFormat(text), text).toBe("edgelist");
      expect(detectFormat(text, "graph.txt"), text).toBe("edgelist");
      expect(detectFormat(text, "graph.net"), text).toBe("edgelist");
    }
  });

  // The three files of #407, with the node ids and link counts Infomap 2.9.2 reads from them.
  it("reads a .net file without headings as a link list", () => {
    const p = parseNetwork("1 2\n2 3\n", "ll.net");

    expect(p.nodeCount).toBe(3);
    expect(Array.from(p.ids ?? [])).toEqual([1, 2, 3]);
    expect(Array.from(p.source)).toEqual([0, 1]);
    expect(Array.from(p.target)).toEqual([1, 2]);
    expect(p.directed).toBe(false);
  });

  it("reads a .txt file with headings as Pajek", () => {
    const p = parseNetwork('*Vertices 3\n1 "0"\n2 "1"\n3 "2"\n*Edges\n1 2\n2 3\n', "pj.txt");

    expect(p.nodeCount).toBe(3);
    expect(Array.from(p.ids ?? [])).toEqual([1, 2, 3]);
    expect(p.labels).toEqual(["0", "1", "2"]);
    expect(p.source.length).toBe(2);
  });

  it("reads *Links as undirected links, with weights", () => {
    const p = parseNetwork('*Vertices 3\n1 "a"\n2 "b"\n3 "c"\n*Links\n1 2\n2 3 2.5\n', "links.net");

    expect(p.nodeCount).toBe(3);
    expect(Array.from(p.source)).toEqual([0, 1]);
    expect(Array.from(p.target)).toEqual([1, 2]);
    expect(Array.from(p.weight)).toEqual([1, 2.5]);
    expect(p.directed).toBe(false); // as Infomap without --directed
  });

  it("reads the lines before the first heading as links, whatever the filename", () => {
    // Infomap 2.9.2 reads 3 nodes and 2 links from this file.
    for (const filename of ["lead.txt", "lead.net"]) {
      const p = parseNetwork("1 2\n*Edges\n2 3\n", filename);

      expect(Array.from(p.ids ?? []), filename).toEqual([1, 2, 3]);
      expect(Array.from(p.source), filename).toEqual([0, 1]);
      expect(Array.from(p.target), filename).toEqual([1, 2]);
    }
    // A line there that is no link is refused, not dropped.
    expect(() => parseNetwork("my network\n*Edges\n2 3\n")).toThrow(/line 1 \("my network"\)/);
  });

  it("does not read the *Links of a *States file, which join state ids, not vertices (#198)", () => {
    const p = parseNetwork('*Vertices 2\n1 "a"\n2 "b"\n*States\n11 1\n12 2\n13 2\n*Links\n11 12\n12 13\n', "s.net");

    expect(Array.from(p.ids ?? [])).toEqual([1, 2]);
    expect(p.labels).toEqual(["a", "b"]);
    expect(p.source.length).toBe(0);
    // Without *Vertices the file is still Pajek, with nothing in it that is read.
    expect(parseNetwork("*States\n11 1\n*Contexts\n1 2 3\n", "s.net").nodeCount).toBe(0);
  });

  it("parses an edge list (the non-Pajek path) as undirected dense indices", () => {
    const p = parseNetwork("# comment\nalice bob 2\nbob carol", "friends.txt");

    expect(p.directed).toBe(false);
    expect(p.labels).toEqual(["alice", "bob", "carol"]);
    expect(Array.from(p.source)).toEqual([0, 1]);
    expect(Array.from(p.target)).toEqual([1, 2]);
    expect(Array.from(p.weight)).toEqual([2, 1]);
    expect(p.positions).toBeUndefined();
    expect(p.ids).toBeUndefined(); // names: no Infomap ids
    expect(Array.from(parseNetwork("7 3\n3 9", "ids.txt").ids ?? [])).toEqual([7, 3, 9]);
  });

  it("routes a .net document through the Pajek parser", () => {
    const p = parseNetwork('*Vertices 2\n1 "x"\n2 "y"\n*Arcs\n1 2', "g.net");
    expect(p.directed).toBe(true);
    expect(p.labels).toEqual(["x", "y"]);
  });
});
