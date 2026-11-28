import { useState } from "react"
import { Icon } from "./ui"

export function passwordProblem(password: string, confirm?: string) {
  if (password.length < 8) return "Password must be at least 8 characters."
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password))
    return "Password must include at least one letter and one number."
  if (confirm !== undefined && password !== confirm)
    return "The two passwords don’t match."
  return null
}

interface PasswordFieldProps {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  autoComplete?: string
}

export function PasswordField({
  label,
  value,
  onChange,
  placeholder = "Enter password",
  autoComplete = "current-password",
}: PasswordFieldProps) {
  const [show, setShow] = useState(false)
  return (
    <label>
      {label}
      <div className="password-input">
        <input
          required
          type={show ? "text" : "password"}
          autoComplete={autoComplete}
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <button
          type="button"
          aria-label={show ? "Hide password" : "Show password"}
          onClick={() => setShow(!show)}
        >
          <Icon name={show ? "EyeOff" : "Eye"} size={17} />
        </button>
      </div>
    </label>
  )
}
