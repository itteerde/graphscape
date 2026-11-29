Molecules as graphs (Graphscape example)
========================================

Open index.html in a browser (double-click is enough, no web server needed).

What you see
  * Atoms are nodes, bonds are edges. Atoms are grouped by element and colored in the usual CPK colors
    (hydrogen white, carbon gray, nitrogen blue, oxygen red, sulfur yellow, phosphorus orange, ...).
  * Bond order is the edge weight and sets the line width: single bonds thin, double bonds thick (hover a bond to see it).
  * Drag the background to turn the molecule (free trackball rotation), wheel to zoom, right-drag to pan.
    Drag an atom to move it. Hover an atom or bond for details.
  * The legend (bottom left) lists the elements with counts. Click an element to select all its atoms,
    Shift+click to add, and use the eye to hide it (hide hydrogens for the skeletal view).
  * The search box (top left) finds atoms: "group:oxygen" selects all oxygens, "group:nitrogen" the nitrogens, "tag:" and "id:" work too.
  * "?" shows all controls, the corner button switches full screen, 2D/3D switches the view.

Files
  index.html                    the page
  molecules.js                  the atom and bond graphs of the 7 molecules (generated)
  graphscape.standalone.js      the Graphscape viewer with three.js included (only in the packaged zip)
  build-molecules.mjs           generator: SMILES -> graph, with a formula check (needs only Node.js)

Add a molecule
  1. Append { name, smiles, formula } to MOLECULES in build-molecules.mjs.
  2. Run: node build-molecules.mjs   (stops with an error if the SMILES does not give the stated formula).
  3. Reload index.html.

Notes
  * The picture is a graph layout of the molecular structure (which atom is bonded to which), not 3D coordinates:
    angles and ring shapes are approximate. For real geometries, supply x, y, z per atom from a chemistry
    toolkit and set layout.autoRun to false.
  * SMILES strings are written in Kekule form (explicit double bonds) without stereo marks.
