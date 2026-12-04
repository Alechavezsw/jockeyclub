import { describe, expect, it } from 'vitest';
import { searchPoolMembers } from '../pool/poolAccess';
import { buildGateMemberIndex, memberByCredentialCode, queryGateMemberIndex } from './gateSearch';

function socio(partial) {
  return { status: 'active', ...partial };
}

const roster = [
  socio({ memberId: '10192', name: 'Oscar Fabian Mercado', documentNumber: '22159037' }),
  socio({ memberId: '5158', name: 'Martha Zapata', documentNumber: '17554932' }),
  socio({ memberId: '88', name: 'Luis Gómez', lastName: 'Gómez', documentNumber: '30111222' }),
  socio({ memberId: '10485', name: 'Lucrecia Del Valle Aracena Bordonaro' }),
  socio({ memberId: '2', name: 'Lucrecia Pérez' }),
  socio({ memberId: '9', name: 'Ana García', status: 'inactive', documentNumber: '40111222' }),
  socio({ memberId: '3', name: 'Ana Alvarez' }),
  socio({ memberId: '4', name: 'Bea Alvarez' }),
  socio({ memberId: '7000001', name: 'Numero Largo', documentNumber: '1234567' }),
  socio({ memberId: '12', name: 'Zoe Cruz', documentNumber: '50000012' }),
];

function ids(query, limit) {
  const index = buildGateMemberIndex(roster);
  return queryGateMemberIndex(index, query, limit).map((member) => member.memberId);
}

describe('memberByCredentialCode', () => {
  it('si el carnet trae el DNI de una ficha activa, encuentra al socio', () => {
    expect(memberByCredentialCode(roster, '33759532')).toBeNull();
    const live = [
      ...roster,
      socio({ memberId: '8740', name: 'Maria Soledad Sanchez', documentNumber: '33759532' }),
      socio({ memberId: '10680', name: 'Melisa Liliana Castellino', documentNumber: '29034906' }),
    ];
    expect(memberByCredentialCode(live, '33759532')?.memberId).toBe('8740');
    expect(memberByCredentialCode(live, '29034906')?.memberId).toBe('10680');
    expect(memberByCredentialCode(live, '8740')?.name).toMatch(/Maria/);
  });

  it('si el número de socio existe, no lo cambia por un DNI igual', () => {
    const live = [
      socio({ memberId: '29034906', name: 'Numero igual al dni', documentNumber: '111' }),
      socio({ memberId: '10680', name: 'Melisa', documentNumber: '29034906' }),
    ];
    expect(memberByCredentialCode(live, '29034906')?.memberId).toBe('29034906');
  });
});

describe('buildGateMemberIndex', () => {
  it('arma una fila por socio y guarda DNI y número para el golpe exacto', () => {
    const index = buildGateMemberIndex(roster);
    expect(index.rows).toHaveLength(roster.length);
    expect(index.exact.get('22159037').member.memberId).toBe('10192');
    expect(index.exact.get('10192').member.name).toMatch(/Oscar/);
    expect(index.exact.get('88').member.name).toMatch(/Luis/);
    expect(index.exact.get('30111222').member.memberId).toBe('88');
  });

  it('acepta padrón vacío, nulo o con fichas rotas', () => {
    expect(buildGateMemberIndex().rows).toEqual([]);
    expect(buildGateMemberIndex(null).rows).toEqual([]);
    const index = buildGateMemberIndex([null, undefined, socio({ name: 'Sin clave' })]);
    expect(index.rows).toHaveLength(3);
    expect(index.exact.size).toBe(0);
    expect(queryGateMemberIndex(index, 'sin').map((member) => member?.name)).toEqual(['Sin clave']);
  });

  it('se queda con el primer DNI si dos fichas lo repiten', () => {
    const index = buildGateMemberIndex([
      socio({ memberId: '1', name: 'Primero', documentNumber: '30111222' }),
      socio({ memberId: '2', name: 'Segundo', documentNumber: '30111222' }),
    ]);
    expect(index.exact.get('30111222').member.memberId).toBe('1');
    expect(queryGateMemberIndex(index, '30111222').map((m) => m.memberId)).toEqual(['1']);
  });

  it('limpia puntos, espacios y letras del documento y del número', () => {
    const index = buildGateMemberIndex([
      socio({ memberId: 'N° 10 192', name: 'Oscar', documentNumber: 'DNI 22.159.037' }),
    ]);
    expect(index.exact.get('22159037').member.name).toBe('Oscar');
    expect(index.exact.get('10192').member.name).toBe('Oscar');
  });

  it('indexa nombre, nombre de pila y apellido aunque falte el nombre compuesto', () => {
    const index = buildGateMemberIndex([
      socio({ memberId: '50', firstName: 'José', lastName: 'Pérez' }),
    ]);
    expect(queryGateMemberIndex(index, 'perez')[0].memberId).toBe('50');
    expect(queryGateMemberIndex(index, 'jose')[0].memberId).toBe('50');
  });
});

describe('queryGateMemberIndex — vacíos', () => {
  const index = buildGateMemberIndex(roster);

  it('no busca si no hay texto', () => {
    expect(queryGateMemberIndex(index, '')).toEqual([]);
    expect(queryGateMemberIndex(index, '   ')).toEqual([]);
    expect(queryGateMemberIndex(index, null)).toEqual([]);
    expect(queryGateMemberIndex(index, undefined)).toEqual([]);
  });

  it('ignora un índice vacío o incompleto', () => {
    expect(queryGateMemberIndex(null, 'ana')).toEqual([]);
    expect(queryGateMemberIndex(undefined, 'ana')).toEqual([]);
    expect(queryGateMemberIndex({}, 'ana')).toEqual([]);
    expect(queryGateMemberIndex({ rows: [] }, 'ana')).toEqual([]);
  });

  it('no matchea puntuación ni una sílaba que no empieza ninguna palabra', () => {
    expect(ids('...')).toEqual([]);
    expect(ids('??')).toEqual([]);
    expect(ids('zz')).toEqual([]);
    expect(ids('xyz')).toEqual([]);
  });
});

describe('queryGateMemberIndex — DNI y número', () => {
  it('resuelve el DNI completo sin recorrer el resto del padrón', () => {
    expect(ids('22159037')).toEqual(['10192']);
    expect(ids('30.111.222')).toEqual(['88']);
    expect(ids('17.554.932')).toEqual(['5158']);
    expect(ids('  40111222  ')).toEqual(['9']);
  });

  it('resuelve un número de socio corto por igualdad, no por prefijo de dos dígitos', () => {
    expect(ids('88')).toEqual(['88']);
    expect(ids('5158')).toEqual(['5158']);
    expect(ids('10192')).toEqual(['10192']);
    expect(ids('12')).toEqual(['12']);
    expect(ids('19')).toEqual([]);
  });

  it('un tramo de tres dígitos o más puede caer dentro del DNI o del número', () => {
    expect(ids('192')).toContain('10192');
    expect(ids('22159')).toContain('10192');
    expect(ids('00012')).toContain('12');
  });

  it('el número exacto gana sobre quien solo contiene esas cifras', () => {
    const index = buildGateMemberIndex([
      socio({ memberId: '5158', name: 'Martha Zapata', documentNumber: '111' }),
      socio({ memberId: '80', name: 'Otro', documentNumber: '9515800' }),
    ]);
    expect(queryGateMemberIndex(index, '5158').map((m) => m.memberId)[0]).toBe('5158');
  });

  it('siete dígitos o más devuelven la ficha exacta, también si está inactiva', () => {
    expect(ids('7000001')).toEqual(['7000001']);
    expect(ids('1234567')).toEqual(['7000001']);
    const hit = queryGateMemberIndex(buildGateMemberIndex(roster), '40111222')[0];
    expect(hit.status).toBe('inactive');
    expect(hit.name).toMatch(/García/);
  });

  it('no inventa un socio si el DNI largo no está', () => {
    expect(ids('99999999')).toEqual([]);
    expect(ids('0000000')).toEqual([]);
  });
});

describe('queryGateMemberIndex — nombre', () => {
  it('encuentra por apellido, sin acento y en cualquier mayúscula', () => {
    expect(ids('mercado')).toEqual(['10192']);
    expect(ids('MERCADO')).toEqual(['10192']);
    expect(ids('gomez')).toEqual(['88']);
    expect(ids('Gómez')).toEqual(['88']);
    expect(ids('garcía')).toEqual(['9']);
    expect(ids('GARCIA')).toEqual(['9']);
  });

  it('acepta el apellido primero y palabras en cualquier orden', () => {
    expect(ids('mercado oscar')).toEqual(['10192']);
    expect(ids('oscar mercado')).toEqual(['10192']);
    expect(ids('fab merc')).toEqual(['10192']);
    expect(ids('Aracena Bordonaro Lucrecia Del Vall')[0]).toBe('10485');
    expect(ids('Aracena Bordonaro Lucrecia Del Vall')).not.toContain('2');
  });

  it('un prefijo corto alcanza y una cola adentro del apellido también', () => {
    expect(ids('lu')).toEqual(expect.arrayContaining(['88', '10485', '2']));
    expect(ids('lu pe')).toEqual(['2']);
    expect(ids('cado')).toEqual(['10192']);
  });

  it('prioriza al socio activo y, si empatan, ordena por nombre', () => {
    const index = buildGateMemberIndex([
      socio({ memberId: 'b', name: 'Bea Alvarez', status: 'active' }),
      socio({ memberId: 'a', name: 'Ana Alvarez', status: 'inactive' }),
      socio({ memberId: 'c', name: 'Ana Alvarez', status: 'active' }),
    ]);
    expect(queryGateMemberIndex(index, 'alvarez').map((m) => m.memberId)).toEqual(['c', 'b', 'a']);
  });

  it('respeta el límite y devuelve menos si no hay tantos', () => {
    const many = Array.from({ length: 20 }, (_, i) => socio({
      memberId: String(i + 1),
      name: `Persona ${String(i).padStart(2, '0')} García`,
    }));
    const index = buildGateMemberIndex(many);
    expect(queryGateMemberIndex(index, 'garcia')).toHaveLength(8);
    expect(queryGateMemberIndex(index, 'garcia', 3)).toHaveLength(3);
    expect(queryGateMemberIndex(index, 'garcia', 0)).toEqual([]);
    expect(queryGateMemberIndex(index, 'garcia', 50)).toHaveLength(20);
  });

  it('la misma consulta dos veces da el mismo resultado', () => {
    const index = buildGateMemberIndex(roster);
    const first = queryGateMemberIndex(index, 'alvarez').map((m) => m.memberId);
    const second = queryGateMemberIndex(index, 'alvarez').map((m) => m.memberId);
    expect(second).toEqual(first);
    expect(index.rows).toHaveLength(roster.length);
  });

  it('coincide con la búsqueda de pileta en los casos de portería', () => {
    const list = roster.slice(0, 5);
    const index = buildGateMemberIndex(list);
    for (const query of ['mercado', '10192', '17.554.932', 'gomez', '30.111.222', 'mercado oscar', 'fab merc']) {
      const gate = queryGateMemberIndex(index, query).map((m) => m.memberId);
      const pool = searchPoolMembers(list, query).map((m) => m.memberId);
      expect(gate).toEqual(pool);
    }
    const typed = 'Aracena Bordonaro Lucrecia Del Vall';
    expect(queryGateMemberIndex(index, typed)[0].memberId).toBe(searchPoolMembers(list, typed)[0].memberId);
  });
});

describe('queryGateMemberIndex — padrón grande', () => {
  it('arma 6000 fichas y responde varias teclas sin demorarse', () => {
    const many = Array.from({ length: 6000 }, (_, i) => socio({
      memberId: String(100000 + i),
      documentNumber: String(30000000 + i),
      name: `Socio ${i} Alvarez`,
      status: i % 17 === 0 ? 'inactive' : 'active',
    }));
    many.push(socio({ memberId: '42', name: 'Nadia Quiroga', documentNumber: '27888999' }));
    const started = performance.now();
    const index = buildGateMemberIndex(many);
    const built = performance.now();
    for (let n = 0; n < 25; n += 1) queryGateMemberIndex(index, 'alva', 8);
    const queried = performance.now();
    expect(index.rows).toHaveLength(6001);
    expect(queryGateMemberIndex(index, '27888999').map((m) => m.memberId)).toEqual(['42']);
    expect(queryGateMemberIndex(index, 'quiroga')[0].memberId).toBe('42');
    expect(queryGateMemberIndex(index, 'alva')).toHaveLength(8);
    expect(built - started).toBeLessThan(400);
    expect(queried - built).toBeLessThan(400);
  });
});
