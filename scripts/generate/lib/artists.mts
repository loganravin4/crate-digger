// Mainstream acts whose careers or biggest hits are 2000 onward: the only subjects song and album
// prompts are built on. Packs: every act fits General; Hip-Hop takes rap and R&B, Pop takes pop.
import type { Pack } from "./types.mts";

export type Act = { name: string; packs: Pack[] };

const G: Pack[] = ["general"];
const H: Pack[] = ["general", "hiphop"];
const P: Pack[] = ["general", "pop"];

const LISTS: Act[] = [
  // Pop
  ...["Taylor Swift", "Ariana Grande", "Billie Eilish", "The Weeknd", "Dua Lipa", "Olivia Rodrigo", "Lady Gaga", "Katy Perry", "Justin Bieber", "Harry Styles",
    "Sabrina Carpenter", "Miley Cyrus", "Selena Gomez", "Lana Del Rey", "Rihanna", "Post Malone", "Doja Cat", "Chappell Roan", "BTS", "BLACKPINK", "One Direction",
    "Bruno Mars", "Ed Sheeran", "Adele", "Beyoncé", "Shawn Mendes", "Camila Cabello", "Charli xcx", "Halsey", "Demi Lovato", "Nick Jonas", "Jonas Brothers",
    "Maroon 5", "OneRepublic", "Sia", "Ke$ha", "P!nk", "Britney Spears", "Christina Aguilera", "Justin Timberlake", "Gwen Stefani", "Fergie", "Kelly Clarkson",
    "Meghan Trainor", "Charlie Puth", "Lorde", "Tate McRae", "Gracie Abrams", "Benson Boone", "Troye Sivan", "Khalid", "Lizzo", "Jason Derulo", "Little Mix",
    "Fifth Harmony", "Avril Lavigne", "Hilary Duff", "Jessie J", "Ellie Goulding", "Rita Ora", "Zara Larsson", "Lewis Capaldi", "Sam Smith", "Hozier", "Coldplay",
    "Imagine Dragons", "Black Eyed Peas", "Shakira", "Jennifer Lopez", "Pitbull", "Flo Rida", "LMFAO", "Carly Rae Jepsen", "NewJeans", "Stray Kids", "TWICE",
  ].map((name) => ({ name, packs: P })),
  // Rap and R&B
  ...["Drake", "Kendrick Lamar", "Kanye West", "Travis Scott", "J. Cole", "Lil Wayne", "Nicki Minaj", "Eminem", "50 Cent", "Missy Elliott", "Nelly", "Future",
    "21 Savage", "Lil Baby", "Metro Boomin", "Megan Thee Stallion", "Childish Gambino", "Mac Miller", "Juice WRLD", "A$AP Rocky", "Tyler, The Creator", "Cardi B",
    "SZA", "Frank Ocean", "Usher", "Chris Brown", "Alicia Keys", "Pharrell Williams", "JAY-Z", "Lil Uzi Vert", "Playboi Carti", "Gunna", "Young Thug", "Lil Nas X",
    "Jack Harlow", "Doechii", "GloRilla", "Latto", "Ice Spice", "Roddy Ricch", "DaBaby", "Polo G", "Rod Wave", "NBA YoungBoy", "Don Toliver", "Kid Cudi", "Big Sean",
    "Wiz Khalifa", "T.I.", "Ludacris", "Lil Jon", "T-Pain", "Akon", "Ne-Yo", "Trey Songz", "Miguel", "Jhené Aiko", "H.E.R.", "Summer Walker", "Brent Faiyaz",
    "Daniel Caesar", "Bryson Tiller", "6LACK", "Beyoncé", "Rihanna", "The Weeknd", "Doja Cat", "Post Malone", "Bruno Mars", "The Game", "Rick Ross", "Meek Mill", "Migos", "Quavo", "Offset", "Gucci Mane", "2 Chainz", "Pop Smoke", "XXXTENTACION",
    "Lil Durk", "Chance the Rapper", "Logic", "Macklemore", "Snoop Dogg", "Ciara", "Mary J. Blige", "John Legend", "Anderson .Paak", "Lauryn Hill",
  ].map((name) => ({ name, packs: H })),
  // Rock, country, Latin, dance: General only
  ...["Linkin Park", "The Killers", "Arctic Monkeys", "Paramore", "Fall Out Boy", "Green Day", "My Chemical Romance", "Panic! At The Disco", "Twenty One Pilots",
    "The Strokes", "Kings of Leon", "Foo Fighters", "The Black Keys", "Muse", "Florence + The Machine", "Tame Impala", "Glass Animals", "The 1975", "Maneskin",
    "Morgan Wallen", "Luke Combs", "Zach Bryan", "Chris Stapleton", "Carrie Underwood", "Kacey Musgraves", "Luke Bryan", "Shaboozey", "Kane Brown", "Lainey Wilson",
    "Bad Bunny", "J Balvin", "Karol G", "Peso Pluma", "Daddy Yankee", "Ozuna", "Rosalía", "Feid", "Rauw Alejandro",
    "Daft Punk", "Calvin Harris", "Avicii", "David Guetta", "The Chainsmokers", "Marshmello", "Skrillex", "Fred again..", "Swedish House Mafia", "Zedd", "Kygo",
  ].map((name) => ({ name, packs: G })),
];

// An act on two lists (Beyoncé is pop and R&B) belongs to both packs.
const merged = new Map<string, Set<Pack>>();
for (const a of LISTS) merged.set(a.name, new Set([...(merged.get(a.name) ?? []), ...a.packs]));
export const ACTS: Act[] = [...merged].map(([name, packs]) => ({ name, packs: [...packs] }));
