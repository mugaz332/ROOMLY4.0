import express from "express";
import multer from "multer";
import dotenv from "dotenv";
import OpenAI, { toFile } from "openai";
import fs from "fs";
import sharp from "sharp";

dotenv.config();

const app = express();

const UPLOADS_DIR = "uploads";
const CONVERTED_DIR = "converted";

fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(CONVERTED_DIR, { recursive: true });

app.use(express.static("."));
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

async function convertirImagen(rutaOriginal) {
    const nuevaRuta = `${CONVERTED_DIR}/${Date.now()}.png`;

    await sharp(rutaOriginal)
        .rotate()
        .flatten({ background: "#ffffff" })
        .png()
        .toFile(nuevaRuta);

    return nuevaRuta;
}
app.get("/", (req, res) => {
    res.sendFile("index.html", {
        root: "."
    });
});
const PORT = process.env.PORT || 3000;
app.post("/generar-diseno", upload.single("imagen"), async (req, res) => {

    try {

        if (!req.file) {
            return res.status(400).json({
                error: "No se recibió ninguna imagen."
            });
        }

        console.log("Archivo recibido:");
        console.log(req.file);

        const rutaConvertida =
            await convertirImagen(req.file.path);

        const imagenOpenAI =
            await toFile(
                fs.createReadStream(rutaConvertida),
                "imagen.png",
                {
                    type: "image/png"
                }
            );

        const prompt = `
Rediseña este ambiente manteniendo la misma habitación.

No cambies paredes, ventanas, puertas ni perspectiva.

Haz que el espacio se vea:
- moderno
- funcional
- ordenado
- realista
- profesional

Reorganiza los muebles y mejora la iluminación.
`;

        const resultado =
            await openai.images.edit({
                model: "gpt-image-1",
                image: imagenOpenAI,
                prompt,
                size: "1024x1024"
            });

        fs.unlinkSync(req.file.path);
        fs.unlinkSync(rutaConvertida);

        res.json({
            imagen:
                resultado.data[0].b64_json
        });

    } catch (error) {

        console.error(error);

        res.status(500).json({
            error:
                error.message
        });

    }

});
app.listen(PORT, () => {
    console.log(`ROOMLY 4.0 funcionando en puerto ${PORT}`);
});