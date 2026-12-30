/**
 * Cria o administrador do ensaio, uma vez. Numa instalação de verdade, use `node ace.js admin:create`,
 * que pergunta os dados.
 */
import { Ignitor } from '@adonisjs/core'

const ROOT = new URL('file:///app/')
const importer = (path) => import(path.startsWith('.') ? new URL(path, ROOT).href : path)
const USERNAME = 'admin_ensaio'

const app = new Ignitor(ROOT, { importer })
  .tap((created) => created.booting(() => import(new URL('./start/env.js', ROOT).href)))
  .createApp('console')
await app.init()
await app.boot()
await app.start(async () => {
  const { default: User } = await import(new URL('./app/models/user.js', ROOT).href)
  if (await User.findBy('username', USERNAME)) return console.log('o administrador já existe')

  const { signupValidator } = await import(new URL('./app/validators/user/signup.js', ROOT).href)
  const { CreateAdminService } = await import(
    new URL('./app/services/user/create_admin_service.js', ROOT).href
  )
  const password = process.env.ADMIN_PASSWORD
  const payload = await signupValidator.validate({
    fullName: 'Administrador do Ensaio',
    username: USERNAME,
    email: 'admin@missionapp.test',
    phoneNumber: '+5521912345678',
    gender: 'FEMALE',
    password,
    passwordConfirmation: password,
  })
  await new CreateAdminService().execute(payload)
  console.log(`administrador criado: ${USERNAME}`)
})
await app.terminate()
