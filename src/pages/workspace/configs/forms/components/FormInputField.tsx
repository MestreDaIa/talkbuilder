import { FieldErrors, UseFormRegister } from "react-hook-form"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

type FormInputFieldProps = {
  label: string; name: string; register?: UseFormRegister<any>; errors: FieldErrors<any>
  type?: string; placeholder: string; disabled?: boolean; readOnly?: boolean; autoComplete?: string
}
export function FormInputField({ label, name, register, errors, type, placeholder, disabled, readOnly, autoComplete }: FormInputFieldProps) {
  return (
    <div className="space-y-1">
      <Label className="text-gray-800">{label}</Label>
      <Input type={type} placeholder={placeholder} disabled={disabled} readOnly={readOnly} autoComplete={autoComplete}
        className="bg-white text-gray-900 border-gray-300 placeholder:text-gray-400 disabled:bg-gray-100 disabled:text-gray-600"
        {...(register?.(name) ?? {})} />
      {errors[name] && <p className="text-sm text-red-600">{errors[name]?.message as string}</p>}
    </div>
  )
}
