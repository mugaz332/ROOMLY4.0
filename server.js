import express from "express";
import multer from "multer";
import dotenv from "dotenv";
import OpenAI, { toFile } from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { z } from "zod";
import fs from "fs";
import sharp from "sharp";
import path from "path";

dotenv.config();

/* =========================================================
   ROOMLY 4.6
========================================================= */

const app = express();
const PORT = process.env.PORT || 3000;

const UPLOADS_DIR = path.resolve("uploads");
const CONVERTED_DIR = path.resolve("converted");

fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(CONVERTED_DIR, { recursive: true });


app.use(express.json());

const upload = multer({
    dest: UPLOADS_DIR,
    limits: {
        fileSize: 25 * 1024 * 1024
    }
});

const openai = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY
});

/* =========================================================
   ESQUEMAS
========================================================= */

const AnalisisRoomly = z.object({

    tipoAmbienteDetectado: z.string(),

    resumen: z.string(),

    mueblesDetectados: z.array(z.string()),

    fortalezas: z.array(z.string()),

    debilidades: z.array(z.string()),

    oportunidades: z.array(z.string()),

    recomendaciones: z.array(z.string()),

    necesidadesCompra: z.array(
        z.object({
            nombre: z.string(),
            cantidad: z.number().int().min(1).max(20),
            prioridad: z.enum([
                "alta",
                "media",
                "baja"
            ]),
            consulta: z.string(),
            motivo: z.string()
        })
    )
});


const InventarioFinal = z.object({

    elementosNuevosVisibles: z.array(
        z.object({
            nombre: z.string(),
            cantidad: z.number().int().min(1).max(20)
        })
    )
});


/* =========================================================
   ARCHIVOS
========================================================= */

async function convertirImagen(rutaOriginal) {

    const nombre =
        `${Date.now()}-${Math.random()
            .toString(16)
            .slice(2)}.png`;

    const nuevaRuta =
        path.join(
            CONVERTED_DIR,
            nombre
        );

    await sharp(
        rutaOriginal,
        {
            failOn: "none",
            animated: false
        }
    )
        .rotate()
        .flatten({
            background: "#ffffff"
        })
        .resize({
            width: 1600,
            height: 1600,
            fit: "inside",
            withoutEnlargement: true
        })
        .png()
        .toFile(nuevaRuta);

    return nuevaRuta;
}


function eliminarArchivo(ruta) {

    if (!ruta) return;

    try {

        if (fs.existsSync(ruta)) {
            fs.unlinkSync(ruta);
        }

    } catch (error) {

        console.error(
            "No se pudo eliminar archivo temporal:",
            error.message
        );
    }
}


/* =========================================================
   NORMALIZACIÓN
========================================================= */

function normalizarTexto(texto = "") {

    return String(texto)
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9\s,]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}


function obtenerMueblesProtegidos(texto = "") {

    return normalizarTexto(texto)
        .split(",")
        .map(x => x.trim())
        .filter(Boolean);
}


function coincideConProtegido(
    nombre,
    protegidos
) {

    const normal =
        normalizarTexto(nombre);

    return protegidos.some(
        protegido => {

            if (!protegido) return false;

            return (
                normal === protegido ||
                normal.startsWith(
                    `${protegido} `
                ) ||
                normal.endsWith(
                    ` ${protegido}`
                )
            );
        }
    );
}


/* =========================================================
   PRECIO
========================================================= */

function precioNumerico(valor) {

    if (typeof valor === "number") {

        return Number.isFinite(valor)
            ? valor
            : 0;
    }

    if (!valor) return 0;

    let texto =
        String(valor)
            .replace(/[^\d.,]/g, "")
            .trim();

    if (!texto) return 0;

    if (
        texto.includes(",") &&
        texto.includes(".")
    ) {

        const coma =
            texto.lastIndexOf(",");

        const punto =
            texto.lastIndexOf(".");

        if (coma > punto) {

            texto =
                texto
                    .replace(/\./g, "")
                    .replace(",", ".");

        } else {

            texto =
                texto.replace(/,/g, "");
        }

    } else if (
        texto.includes(",")
    ) {

        const partes =
            texto.split(",");

        if (
            partes.length === 2 &&
            partes[1].length <= 2
        ) {

            texto =
                texto.replace(",", ".");

        } else {

            texto =
                texto.replace(/,/g, "");
        }
    }

    const numero =
        Number.parseFloat(texto);

    return Number.isFinite(numero)
        ? numero
        : 0;
}


/* =========================================================
   TIENDAS
========================================================= */

const TIENDAS_ROOMLY = [

    {
        nombre: "Sodimac",
        dominios: [
            "sodimac.com.pe"
        ]
    },

    {
        nombre: "Promart",
        dominios: [
            "promart.pe"
        ]
    },

    {
        nombre: "Falabella",
        dominios: [
            "falabella.com.pe"
        ]
    },

    {
        nombre: "Tottus",
        dominios: [
            "tottus.com.pe"
        ]
    },

    {
        nombre: "Plaza Vea",
        dominios: [
            "plazavea.com.pe"
        ]
    },

    {
        nombre: "Ripley",
        dominios: [
            "simple.ripley.com.pe",
            "ripley.com.pe"
        ]
    },

    {
        nombre: "Oechsle",
        dominios: [
            "oechsle.pe"
        ]
    }
];


function hostnameSeguro(url = "") {

    try {

        return new URL(url)
            .hostname
            .toLowerCase()
            .replace(/^www\./, "");

    } catch {

        return "";
    }
}


function identificarTienda(producto = {}) {

    const enlace =
        producto.product_link ||
        producto.link ||
        "";

    const hostname =
        hostnameSeguro(enlace);

    for (const tienda of TIENDAS_ROOMLY) {

        if (
            tienda.dominios.some(
                dominio =>
                    hostname === dominio ||
                    hostname.endsWith(
                        `.${dominio}`
                    )
            )
        ) {

            return tienda.nombre;
        }
    }

    return (
        producto.source ||
        producto.merchant ||
        producto.seller ||
        "Tienda online"
    );
}


function esTiendaPermitida(producto = {}) {

    const enlace =
        producto.product_link ||
        producto.link ||
        "";

    const hostname =
        hostnameSeguro(enlace);

    return TIENDAS_ROOMLY.some(
        tienda =>
            tienda.dominios.some(
                dominio =>
                    hostname === dominio ||
                    hostname.endsWith(
                        `.${dominio}`
                    )
            )
    );
}


/* =========================================================
   SERPAPI
========================================================= */

async function consultarSerpApi(parametros) {

    if (!process.env.SERPAPI_KEY) {

        throw new Error(
            "Falta SERPAPI_KEY en el archivo .env."
        );
    }

    const params =
        new URLSearchParams({
            ...parametros,
            api_key:
                process.env.SERPAPI_KEY
        });

    const respuesta =
        await fetch(
            `https://serpapi.com/search.json?${params.toString()}`
        );

    if (!respuesta.ok) {

        const texto =
            await respuesta.text();

        throw new Error(
            `SerpAPI respondió ${respuesta.status}: ${texto.slice(0, 180)}`
        );
    }

    return respuesta.json();
}


function normalizarProducto(
    producto,
    consulta
) {

    const precio =
        precioNumerico(
            producto.extracted_price ??
            producto.price
        );

    return {

        nombre:
            producto.title ||
            "Producto recomendado",

        consulta,

        precio,

        tienda:
            identificarTienda(producto),

        imagen:
            producto.thumbnail ||
            producto.image ||
            "",

        enlace:
            producto.product_link ||
            producto.link ||
            "",

        tiendaPermitida:
            esTiendaPermitida(producto)
    };
}


async function buscarShopping(consulta) {

    const datos =
        await consultarSerpApi({

            engine:
                "google_shopping",

            q:
                `${consulta} Perú`,

            gl:
                "pe",

            hl:
                "es"
        });

    return [

        ...(datos.shopping_results || []),

        ...(datos.inline_shopping_results || [])

    ]
        .map(
            producto =>
                normalizarProducto(
                    producto,
                    consulta
                )
        )
        .filter(
            producto =>
                producto.precio > 0 &&
                producto.enlace
        );
}


/* =========================================================
   BÚSQUEDA DIRECTA EN TIENDAS
========================================================= */

async function buscarEnTienda(
    consulta,
    tienda
) {

    const dominio =
        tienda.dominios[0];

    const datos =
        await consultarSerpApi({

            engine: "google",

            q:
                `site:${dominio} ${consulta}`,

            gl: "pe",

            hl: "es",

            num: "10"
        });

    return (datos.organic_results || [])
        .map(resultado => {

            const texto =
                [
                    resultado.title,
                    resultado.snippet
                ]
                    .filter(Boolean)
                    .join(" ");

            const coincidencia =
                texto.match(
                    /(?:S\/\.?|S\/|PEN)\s*([\d.,]+)/i
                );

            const precio =
                coincidencia
                    ? precioNumerico(
                        coincidencia[1]
                    )
                    : 0;

            return {

                nombre:
                    resultado.title ||
                    consulta,

                consulta,

                precio,

                tienda:
                    tienda.nombre,

                imagen:
                    resultado.thumbnail ||
                    "",

                enlace:
                    resultado.link ||
                    "",

                tiendaPermitida:
                    true
            };
        })
        .filter(
            producto =>
                producto.precio > 0 &&
                producto.enlace
        );
}


/* =========================================================
   DUPLICADOS
========================================================= */

function eliminarDuplicados(lista) {

    const vistos =
        new Set();

    return lista.filter(
        producto => {

            const clave =
                producto.enlace
                    .toLowerCase()
                    .trim();

            if (
                !clave ||
                vistos.has(clave)
            ) {

                return false;
            }

            vistos.add(clave);

            return true;
        }
    );
}


/* =========================================================
   BUSCAR PRODUCTO
========================================================= */

async function buscarProductosReales(
    consulta
) {

    console.log(
        `🔎 Buscando: ${consulta}`
    );

    let encontrados = [];

    try {

        encontrados.push(
            ...await buscarShopping(
                consulta
            )
        );

    } catch (error) {

        console.error(
            "Shopping:",
            error.message
        );
    }


    /*
       Si Shopping no devuelve suficientes
       productos de nuestras tiendas,
       buscamos directamente.
    */

    const permitidosIniciales =
        encontrados.filter(
            x => x.tiendaPermitida
        );

    if (
        permitidosIniciales.length < 3
    ) {

        for (
            const tienda
            of TIENDAS_ROOMLY
        ) {

            try {

                const adicionales =
                    await buscarEnTienda(
                        consulta,
                        tienda
                    );

                encontrados.push(
                    ...adicionales
                );

            } catch (error) {

                console.error(
                    `${tienda.nombre}:`,
                    error.message
                );
            }
        }
    }


    encontrados =
        eliminarDuplicados(
            encontrados
        );


    /*
       SOLO PRIORIZAMOS TIENDAS DEL PROYECTO.
    */

    encontrados.sort(
        (a, b) => {

            if (
                a.tiendaPermitida &&
                !b.tiendaPermitida
            ) return -1;

            if (
                !a.tiendaPermitida &&
                b.tiendaPermitida
            ) return 1;

            if (
                a.imagen &&
                !b.imagen
            ) return -1;

            if (
                !a.imagen &&
                b.imagen
            ) return 1;

            return (
                a.precio -
                b.precio
            );
        }
    );


    return encontrados;
}


/* =========================================================
   ANALIZAR HABITACIÓN
========================================================= */

async function analizarEspacio({

    rutaImagen,

    largo,
    ancho,
    alto,

    ambiente,
    estilo,

    presupuesto,

    mueblesUsuario

}) {

    const base64 =
        fs.readFileSync(
            rutaImagen,
            "base64"
        );


    const respuesta =
        await openai.chat.completions.parse({

            model:
                process.env.ANALYSIS_MODEL ||
                "gpt-4.1-mini",

            messages: [

                {
                    role: "system",

                    content: `
Eres el diseñador de interiores de Roomly.

Debes analizar la fotografía real del usuario
y proponer mejoras REALISTAS.

REGLA CRÍTICA:

El cliente tiene un presupuesto máximo.

La propuesta NO puede requerir compras que
superen ese presupuesto.

Además, los muebles que el cliente marque
como "conservar" YA EXISTEN.

Por tanto:

- no debes recomendar comprarlos;
- no deben formar parte del presupuesto;
- deben mantenerse en el diseño;
- puedes reorganizarlos;
- puedes combinarlos con productos nuevos.

No confundas un mueble conservado con accesorios
relacionados.

Ejemplo:

Si conserva "cama", no comprar otra cama.
Pero sí puedes recomendar ropa de cama si es necesaria.

Si conserva "mesa", no comprar otra mesa.
No asumas automáticamente que una mesa de noche
es la misma mesa: usa el contexto visual.

ANÁLISIS:

Resumen:
máximo 2 oraciones.

Fortalezas:
máximo 3.

Debilidades:
máximo 3.

Oportunidades:
máximo 4.

Recomendaciones:
máximo 4.

Después crea necesidades de compra.

Cada necesidad debe tener:

- nombre;
- cantidad;
- prioridad;
- consulta comercial;
- motivo.

PRIORIDADES:

alta =
necesaria para resolver problemas funcionales.

media =
mejora importante.

baja =
principalmente decorativa.

No agregues decoración innecesaria.

No limites artificialmente la cantidad de productos,
pero prioriza una solución viable con el presupuesto.
`
                },

                {
                    role: "user",

                    content: [

                        {
                            type: "text",

                            text: `
AMBIENTE:
${ambiente}

DIMENSIONES:
${largo} x ${ancho} x ${alto} m

ESTILO:
${estilo}

PRESUPUESTO MÁXIMO:
S/ ${presupuesto}

MUEBLES QUE DEBEN CONSERVARSE:
${mueblesUsuario || "Ninguno indicado"}

Analiza el espacio y determina qué debería
comprarse para mejorarlo.

No incluyas como compra ningún mueble que
el usuario haya indicado conservar.
`
                        },

                        {
                            type:
                                "image_url",

                            image_url: {

                                url:
                                    `data:image/png;base64,${base64}`
                            }
                        }
                    ]
                }
            ],

            response_format:
                zodResponseFormat(
                    AnalisisRoomly,
                    "analisis_roomly"
                )
        });


    const analisis =
        respuesta
            .choices[0]
            .message
            .parsed;


    if (!analisis) {

        throw new Error(
            "No se pudo analizar la habitación."
        );
    }


    /*
       SEGUNDA BARRERA:
       eliminamos necesidades que coincidan
       directamente con muebles protegidos.
    */

    const protegidos =
        obtenerMueblesProtegidos(
            mueblesUsuario
        );


    analisis.necesidadesCompra =
        analisis.necesidadesCompra.filter(
            necesidad =>
                !coincideConProtegido(
                    necesidad.nombre,
                    protegidos
                )
        );


    return analisis;
}


/* =========================================================
   SELECCIÓN COMERCIAL BAJO PRESUPUESTO
========================================================= */

function valorPrioridad(prioridad) {

    if (prioridad === "alta") {
        return 3;
    }

    if (prioridad === "media") {
        return 2;
    }

    return 1;
}


async function construirPlanCompra({

    necesidades,

    presupuesto,

    mueblesUsuario

}) {

    const protegidos =
        obtenerMueblesProtegidos(
            mueblesUsuario
        );


    const necesidadesValidas =
        necesidades

            .filter(
                necesidad =>
                    !coincideConProtegido(
                        necesidad.nombre,
                        protegidos
                    )
            )

            .sort(
                (a, b) =>
                    valorPrioridad(
                        b.prioridad
                    ) -
                    valorPrioridad(
                        a.prioridad
                    )
            );


    /*
       Dejamos 5% de margen.
       Así evitamos diseñar al límite absoluto.
    */

    const limite =
        presupuesto * 0.95;


    let total = 0;

    const seleccionados = [];

    const descartados = [];


    for (
        const necesidad
        of necesidadesValidas
    ) {

        try {

            const resultados =
                await buscarProductosReales(
                    necesidad.consulta
                );


            /*
               Primero intentamos usar tiendas
               explícitamente permitidas.
            */

            const candidatosPermitidos =
                resultados.filter(
                    producto =>
                        producto.tiendaPermitida &&
                        producto.precio > 0 &&
                        producto.enlace
                );


            const candidatos =
                candidatosPermitidos.length
                    ? candidatosPermitidos
                    : resultados.filter(
                        producto =>
                            producto.precio > 0 &&
                            producto.enlace
                    );


            /*
               Ordenamos por precio.
            */

            candidatos.sort(
                (a, b) =>
                    a.precio -
                    b.precio
            );


            /*
               Elegimos el primer producto
               cuyo subtotal quepa.
            */

            let elegido = null;

            for (
                const candidato
                of candidatos
            ) {

                const subtotal =
                    candidato.precio *
                    necesidad.cantidad;

                if (
                    total + subtotal <=
                    limite
                ) {

                    elegido = {
                        ...candidato,

                        nombreNecesidad:
                            necesidad.nombre,

                        cantidad:
                            necesidad.cantidad,

                        prioridad:
                            necesidad.prioridad,

                        motivo:
                            necesidad.motivo,

                        precioUnitario:
                            Number(
                                candidato.precio.toFixed(2)
                            ),

                        subtotal:
                            Number(
                                subtotal.toFixed(2)
                            )
                    };

                    break;
                }
            }


            if (elegido) {

                seleccionados.push(
                    elegido
                );

                total +=
                    elegido.subtotal;

            } else {

                descartados.push({

                    ...necesidad,

                    razon:
                        "No se encontró una opción que entrara en el presupuesto disponible."
                });
            }

        } catch (error) {

            console.error(
                `Error buscando ${necesidad.nombre}:`,
                error.message
            );

            descartados.push({

                ...necesidad,

                razon:
                    "No se pudo encontrar un producto válido."
            });
        }
    }


    return {

        lista:
            seleccionados,

        descartados,

        presupuesto:
            Number(
                presupuesto.toFixed(2)
            ),

        limiteDiseno:
            Number(
                limite.toFixed(2)
            ),

        costoTotal:
            Number(
                total.toFixed(2)
            ),

        restante:
            Number(
                (
                    presupuesto -
                    total
                ).toFixed(2)
            ),

        porcentajeUsado:
            Number(
                (
                    total /
                    presupuesto *
                    100
                ).toFixed(1)
            ),

        cantidadProductos:
            seleccionados.length,

        estado:
            "dentro_presupuesto"
    };
}


/* =========================================================
   GENERAR DISEÑO
========================================================= */

async function generarDiseno({

    rutaImagen,

    ambiente,
    estilo,

    largo,
    ancho,
    alto,

    presupuesto,

    mueblesUsuario,

    analisis,

    planCompra

}) {

    const archivo =
        await toFile(

            fs.createReadStream(
                rutaImagen
            ),

            "habitacion.png",

            {
                type:
                    "image/png"
            }
        );


    const comprasTexto =
        planCompra.lista.length

            ? planCompra.lista

                .map(
                    (producto, i) =>

`${i + 1}. ${producto.nombreNecesidad}
Producto de referencia: ${producto.nombre}
Cantidad: ${producto.cantidad}
Precio unitario: S/ ${producto.precioUnitario.toFixed(2)}
Subtotal: S/ ${producto.subtotal.toFixed(2)}
Tienda: ${producto.tienda}`
                )

                .join("\n\n")

            : "No se aprobaron compras nuevas.";


    const prompt = `
Rediseña EXACTAMENTE la habitación de la fotografía.

NO crees otra habitación.

CONSERVA:

- paredes;
- ventanas;
- puertas;
- techo;
- piso;
- perspectiva;
- proporciones;
- arquitectura existente.

AMBIENTE:
${ambiente}

DIMENSIONES:
${largo} x ${ancho} x ${alto} m

ESTILO:
${estilo}

PRESUPUESTO MÁXIMO:
S/ ${presupuesto}

COSTO DE PRODUCTOS APROBADOS:
S/ ${planCompra.costoTotal}

MUEBLES QUE OBLIGATORIAMENTE DEBES CONSERVAR:
${mueblesUsuario || "Ninguno indicado"}

FORTALEZAS:
${analisis.fortalezas.join("; ")}

DEBILIDADES:
${analisis.debilidades.join("; ")}

OPORTUNIDADES:
${analisis.oportunidades.join("; ")}

PRODUCTOS NUEVOS APROBADOS:

${comprasTexto}

REGLA CRÍTICA:

Los únicos objetos NUEVOS que puedes incorporar
al diseño son los productos aprobados anteriormente.

NO agregues:

- muebles nuevos no presupuestados;
- lámparas no presupuestadas;
- alfombras no presupuestadas;
- cuadros no presupuestados;
- plantas no presupuestadas;
- espejos no presupuestados;
- organizadores no presupuestados;
- textiles nuevos no presupuestados;
- accesorios decorativos no presupuestados.

Puedes reutilizar y reorganizar objetos que ya
sean claramente visibles en la fotografía original.

Los muebles indicados por el cliente como
"conservar" deben seguir presentes.

NO los reemplaces por versiones nuevas.

El diseño final debe ser realista,
funcional y reproducible usando:

1. los objetos existentes;
2. los muebles conservados;
3. exclusivamente los productos nuevos aprobados.

No excedas conceptualmente el presupuesto.
`;


    const resultado =
        await openai.images.edit({

            model:
                "gpt-image-1.5",

            image:
                archivo,

            prompt,

            size:
                "1024x1024"
        });


    const imagen =
        resultado
            ?.data
            ?.[0]
            ?.b64_json;


    if (!imagen) {

        throw new Error(
            "No se recibió la imagen generada."
        );
    }


    return imagen;
}


/* =========================================================
   AUDITORÍA INTERNA
========================================================= */

async function auditarDiseno(
    imagenBase64
) {

    try {

        const respuesta =
            await openai.chat.completions.parse({

                model:
                    process.env.ANALYSIS_MODEL ||
                    "gpt-4.1-mini",

                messages: [

                    {
                        role:
                            "system",

                        content: `
Analiza esta imagen de interior.

Identifica únicamente los objetos nuevos
claramente visibles que normalmente tendrían
que comprarse para reproducir el diseño.

No incluyas arquitectura.

No inventes objetos.

Agrupa objetos iguales e indica cantidad.

Esta información es únicamente para auditoría
interna de Roomly.
`
                    },

                    {
                        role: "user",

                        content: [

                            {
                                type: "text",

                                text:
                                    "Audita los objetos visibles del diseño."
                            },

                            {
                                type:
                                    "image_url",

                                image_url: {

                                    url:
                                        `data:image/png;base64,${imagenBase64}`
                                }
                            }
                        ]
                    }
                ],

                response_format:
                    zodResponseFormat(
                        InventarioFinal,
                        "auditoria_diseno"
                    )
            });


        return (
            respuesta
                .choices[0]
                .message
                .parsed ||
            {
                elementosNuevosVisibles: []
            }
        );

    } catch (error) {

        console.error(
            "Auditoría visual:",
            error.message
        );

        return {
            elementosNuevosVisibles: []
        };
    }
}


/* =========================================================
   RUTA
========================================================= */

app.get(
    "/",
    (req, res) => {

        res.sendFile(
            path.resolve(
                "index.html"
            )
        );
    }
);


/* =========================================================
   ENDPOINT
========================================================= */

app.post(

    "/generar-diseno",

    upload.single("imagen"),

    async (req, res) => {

        let original = null;
        let convertida = null;

        try {

            if (!req.file) {

                return res
                    .status(400)
                    .json({
                        error:
                            "No se recibió ninguna imagen."
                    });
            }


            original =
                req.file.path;


            const {
                largo,
                ancho,
                alto,
                ambiente,
                estilo,
                presupuesto,
                muebles
            } = req.body;


            const largoN =
                Number(largo);

            const anchoN =
                Number(ancho);

            const altoN =
                Number(alto);

            const presupuestoN =
                Number(presupuesto);


            if (
                !Number.isFinite(largoN) ||
                largoN <= 0 ||

                !Number.isFinite(anchoN) ||
                anchoN <= 0 ||

                !Number.isFinite(altoN) ||
                altoN <= 0 ||

                !Number.isFinite(presupuestoN) ||
                presupuestoN <= 0 ||

                !ambiente ||
                !estilo
            ) {

                return res
                    .status(400)
                    .json({
                        error:
                            "Completa correctamente todos los datos."
                    });
            }


            console.log(
                "\n========== ROOMLY 4.6 =========="
            );


            console.log(
                "1/5 Procesando fotografía..."
            );

            convertida =
                await convertirImagen(
                    original
                );


            console.log(
                "2/5 Analizando espacio..."
            );

            const analisis =
                await analizarEspacio({

                    rutaImagen:
                        convertida,

                    largo:
                        largoN,

                    ancho:
                        anchoN,

                    alto:
                        altoN,

                    ambiente,

                    estilo,

                    presupuesto:
                        presupuestoN,

                    mueblesUsuario:
                        muebles
                });


            console.log(
                "3/5 Buscando y optimizando productos..."
            );

            const productos =
                await construirPlanCompra({

                    necesidades:
[],
                    presupuesto:
                        presupuestoN,

                    mueblesUsuario:
                        muebles
                });


            console.log(
                `Costo aprobado: S/ ${productos.costoTotal.toFixed(2)} / S/ ${presupuestoN.toFixed(2)}`
            );


            console.log(
                "4/5 Generando diseño..."
            );

            const imagen =
                await generarDiseno({

                    rutaImagen:
                        convertida,

                    ambiente,

                    estilo,

                    largo:
                        largoN,

                    ancho:
                        anchoN,

                    alto:
                        altoN,

                    presupuesto:
                        presupuestoN,

                    mueblesUsuario:
                        muebles,

                    analisis,

                    planCompra:
                        productos
                });


            console.log(
                "5/5 Auditando diseño..."
            );

            const auditoria =
                await auditarDiseno(
                    imagen
                );


            console.log(
                `Productos comprados: ${productos.cantidadProductos}`
            );

            console.log(
                `Total: S/ ${productos.costoTotal.toFixed(2)}`
            );

            console.log(
                `Saldo: S/ ${productos.restante.toFixed(2)}`
            );

            console.log(
                "================================\n"
            );


            res.json({

                ok: true,

                version:
                    "4.6",

                imagen,

                analisis,

                productos,

                auditoria
            });


        } catch (error) {

            console.error(
                "ERROR ROOMLY:",
                error
            );

            res
                .status(500)
                .json({

                    ok: false,

                    error:
                        error.message ||
                        "No se pudo completar el proceso."
                });

        } finally {

            eliminarArchivo(
                original
            );

            eliminarArchivo(
                convertida
            );
        }
    }
);


/* =========================================================
   MULTER
========================================================= */

app.use(
    (
        error,
        req,
        res,
        next
    ) => {

        if (
            error instanceof
            multer.MulterError
        ) {

            if (
                error.code ===
                "LIMIT_FILE_SIZE"
            ) {

                return res
                    .status(400)
                    .json({
                        error:
                            "La imagen supera los 25 MB."
                    });
            }

            return res
                .status(400)
                .json({
                    error:
                        error.message
                });
        }

        next(error);
    }
);


/* =========================================================
   INICIAR
========================================================= */

app.listen(
    PORT,
    () => {

        console.log(
            `ROOMLY 4.6 funcionando en puerto ${PORT}`
        );
    }
);